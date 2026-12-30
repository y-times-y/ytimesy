import { ec2WorkspaceUsers, userListed } from "#/domain/machine-provider";
import { storageLevel } from "#/domain/storage-retention";
import { LOAD_USER_PREFIX, TEST_ACCOUNT_ID } from "#/domain/test-account";
import {
	type HostScalingEnv,
	hostScalingConfig,
} from "#/domain/workspace-host-scaling";
import { ec2DailySpendUsd } from "#/domain/workspace-placement";
import {
	createWorkspaceHostScaler,
	type HostScalingState,
	type UnsavedEc2Chat,
} from "#/server/services/workspace-host-scaling";
import {
	autoscalingClient,
	instanceRoleCredentials,
} from "../../../../infra/workspace-host/scaler.mjs";
import { database } from "../database";
import {
	FLEET_OBSERVATION_FRESH_MS,
	latestRunningObservation,
	latestStorageObservation,
} from "../freestyle/storage-guard";

/** Freestyle's disk is full by a fresh observation; unknown or stale is not full. */
async function freestyleStorageFull() {
	const observed = await latestStorageObservation();
	return Boolean(
		observed &&
			Date.now() - observed.at.getTime() <= FLEET_OBSERVATION_FRESH_MS &&
			storageLevel(observed.fraction) === "full",
	);
}

import { alertOwner } from "../owner-alerts";
import { checkpointForScaleDown } from "./host-scaling-checkpoint";
import { ec2PlacementContext } from "./placement-live";
import {
	liveEc2WorkInProgress,
	markEc2WorkInProgressSaved,
	saveEc2WorkInProgress,
} from "./work-in-progress";

type Settings = HostScalingEnv &
	NonNullable<Parameters<typeof ec2PlacementContext>[0]>;

const epoch = (value: Date | null) => (value ? value.getTime() : null);

/** The shared scaling state: one row, read and claimed by whichever origin node holds the minute. */
export const hostScalingState = {
	async read(): Promise<HostScalingState> {
		const result = await database().query<{
			low_since: Date | null;
			last_wake_at: Date | null;
			last_scale_down_at: Date | null;
		}>(
			`/* hostScalingState.read */ select low_since, last_wake_at, last_scale_down_at
			 from workspace_host_scaling where singleton`,
		);
		const row = result.rows[0];
		return {
			lowSince: epoch(row?.low_since ?? null),
			lastWakeAt: epoch(row?.last_wake_at ?? null),
			lastScaleDownAt: epoch(row?.last_scale_down_at ?? null),
		};
	},
	async setLowSince(at: number | null) {
		await database().query(
			`/* hostScalingState.setLowSince */ insert into workspace_host_scaling(singleton, low_since)
			 values (true, $1) on conflict (singleton) do update set low_since=excluded.low_since, updated_at=now()`,
			[at === null ? null : new Date(at)],
		);
	},
	/** One SetDesiredCapacity per window across wake and scale-down, whichever node asks first. */
	async claim(kind: "wake" | "scale-down", minGapMs: number) {
		const column = kind === "wake" ? "last_wake_at" : "last_scale_down_at";
		const result = await database().query(
			`/* hostScalingState.claim */ insert into workspace_host_scaling(singleton, ${column})
			 values (true, now())
			 on conflict (singleton) do update set ${column}=now(), updated_at=now()
			 where coalesce(workspace_host_scaling.last_wake_at, '-infinity') < now() - make_interval(secs => $1)
			   and coalesce(workspace_host_scaling.last_scale_down_at, '-infinity') < now() - make_interval(secs => $1)
			 returning 1`,
			[minGapMs / 1000],
		);
		return result.rows.length > 0;
	},
};

/**
 * EC2 chats with a turn running. Children count: a subagent's turn runs
 * commands on its parent's machine.
 */
async function runningTurns() {
	const result = await database().query<{ n: number }>(
		`/* hostScaling.runningTurns */ select count(*)::int n from agent_session
		 where machine_provider='ec2' and provider_ref is not null and turn_status='running'`,
	);
	return result.rows[0]?.n ?? 0;
}

/**
 * The root chats on EC2 whose last saved work tree is older than the latest
 * write of any chat on the same machine. The test account and the load users
 * are left out: they hold no work worth keeping, and their read-only GitHub
 * token could never save, which would keep the host up forever.
 */
/** Idle hours after which a chat that was never saved no longer holds a host up. */
export const STALE_NEVER_SAVED_HOURS = 72;

export const UNSAVED_EC2_CHATS_SQL = `/* hostScaling.unsaved */ select r.id, r.user_id, r.project_id, r.provider_ref
		 from agent_session r
		 where r.machine_provider='ec2' and r.provider_ref is not null and r.parent_session_id is null
		   and r.user_id <> '${TEST_ACCOUNT_ID}' and r.user_id not like '${LOAD_USER_PREFIX}%'
		   and (r.ec2_wip_saved_at is null or r.ec2_wip_saved_at <
		     (select max(c.updated_at) from agent_session c where c.provider_ref=r.provider_ref))
		   -- A save runs at the end of every EC2 turn: a chat with no save at all that has been idle for
		   -- ${STALE_NEVER_SAVED_HOURS} hours predates saving (or its workspace is long gone) and holds no work
		   -- to lose. Without this one such chat held every host up for hours (2026-12-05).
		   and not (r.ec2_wip_saved_at is null
		     and r.updated_at < now() - interval '${STALE_NEVER_SAVED_HOURS} hours')
		 order by r.updated_at desc limit $1`;

/**
 * Root chats on EC2 whose last saved work tree is older than the latest
 * write of any chat on the same machine (children write too, and only a
 * root's turn end saves). Never saved counts as unsaved.
 */
async function unsavedChats(limit: number): Promise<UnsavedEc2Chat[]> {
	const result = await database().query<{
		id: string;
		user_id: string;
		project_id: string;
		provider_ref: string;
	}>(UNSAVED_EC2_CHATS_SQL, [limit]);
	return result.rows.map((row) => ({
		id: row.id,
		userId: row.user_id,
		projectId: row.project_id,
		providerRef: row.provider_ref,
	}));
}

/**
 * What the burst rule decides on: the sum over the hosts that answered, or null
 * (unknown) when none did. A reading nobody could take is not an empty fleet:
 * on 2026-12-05 the AWS origin could not reach any host (TLS handshake failure
 * on the two level host names), read 0 free slots, and ordered a host on every
 * burst until the group sat at its maximum of 8.
 */
export function fleetFromHealth(
	hosts:
		| readonly {
				readonly host?: string;
				readonly health: {
					readonly capacity: number;
					readonly freeSlots: number;
					/** A spot host about to be reclaimed: it takes no new work, so it does not count as part of the fleet. */
					readonly draining?: boolean;
				} | null;
		  }[]
		| null,
): { hosts: number; capacity: number; freeSlots: number } | null {
	const answering = (hosts ?? []).flatMap((host) =>
		host.health ? [host.health] : [],
	);
	if (answering.length === 0) return null;
	// A draining host answered: the fleet is known, and it has no room there. It is not counted, so a fleet of nothing but
	// draining hosts reads as empty (a replacement is needed), never as unknown.
	const usable = answering.filter((health) => !health.draining);
	return {
		hosts: usable.length,
		capacity: usable.reduce((n, h) => n + h.capacity, 0),
		freeSlots: usable.reduce((n, h) => n + h.freeSlots, 0),
	};
}

/** EC2 chats created within the window: the placements a burst is made of (children included, they take slots too). */
export const RECENT_EC2_PLACEMENTS_SQL = `/* hostScaling.recentPlacements */ select count(*)::int n from agent_session
		 where machine_provider='ec2' and provider_ref is not null
		   and created_at > now() - make_interval(secs => $1)`;

/** New root chats created within the window, whoever made them: the demand a burst is made of before it is placed. */
export const RECENT_NEW_CHATS_SQL = `/* hostScaling.recentNewChats */ select count(*)::int n from agent_session
		 where parent_session_id is null and created_at > now() - make_interval(secs => $1)`;

async function recentNewChats(windowMs: number) {
	const result = await database().query<{ n: number }>(RECENT_NEW_CHATS_SQL, [
		windowMs / 1000,
	]);
	return result.rows[0]?.n ?? 0;
}

async function recentEc2Placements(windowMs: number) {
	const result = await database().query<{ n: number }>(
		RECENT_EC2_PLACEMENTS_SQL,
		[windowMs / 1000],
	);
	return result.rows[0]?.n ?? 0;
}

/**
 * The users whose chats count as an owner trial's activity. Not the test
 * account: every deploy's check writes chats as it, which kept a metal host up
 * all day for nobody (2026-12-29: 17 hours, its chats the only ones on EC2).
 * With no host up they start on Freestyle, as people's do.
 */
export const OWNER_TRIAL_ACTIVE_SQL = `/* hostScaling.ownerActive */ select distinct user_id from agent_session
		 where user_id <> '${TEST_ACCOUNT_ID}'
		   and (turn_status='running' or updated_at > now() - make_interval(secs => $1))`;

/** Whether a user named in YTIMESY_EC2_PREFER_USERS has a chat running or written to within the window. */
async function ownerTrialActive(
	env: Settings,
	withinMs: number,
): Promise<boolean> {
	const named = ec2WorkspaceUsers(env.YTIMESY_EC2_PREFER_USERS);
	if (named.size === 0) return false;
	const result = await database().query<{ user_id: string }>(
		OWNER_TRIAL_ACTIVE_SQL,
		[withinMs / 1000],
	);
	return result.rows.some((row) => userListed(named, row.user_id));
}

/**
 * The origin's host scaling pass, or null when it is switched off
 * (YTIMESY_EC2_HOST_SCALING is not "on"): then nothing is built or read.
 * AWS calls use the origin's instance role (ytimesy-origin), which needs
 * Describe and SetDesiredCapacity on the workspace host groups, Docker and
 * Firecracker (infra/alchemy/origin.run.ts); YTIMESY_EC2_HOST_GROUP names the
 * one it wakes and retires.
 */
export function liveWorkspaceHostScaler(env: Settings = process.env) {
	const config = hostScalingConfig(env);
	if (!config.enabled) return null;
	const placement = ec2PlacementContext(env);
	const workInProgress = liveEc2WorkInProgress(env);
	const aws = autoscalingClient({
		group: config.group,
		region: config.region,
		credentials: instanceRoleCredentials(),
	});
	const ec2Enabled = /^(1|true)$/i.test(
		env.YTIMESY_EC2_WORKSPACES?.trim() ?? "",
	);
	return createWorkspaceHostScaler({
		config,
		ec2Configured: ec2Enabled && !!placement && !!workInProgress,
		readRunning: latestRunningObservation,
		storageFull: freestyleStorageFull,
		aws,
		state: hostScalingState,
		ownerActive: (withinMs) => ownerTrialActive(env, withinMs),
		chats: { runningTurns, unsaved: unsavedChats },
		newChats: (windowMs) => recentNewChats(windowMs).catch(() => null),
		burst: async (windowMs) => {
			if (!placement) return null;
			const { ec2, reads, settings } = placement;
			const [hosts, placements, slotHours] = await Promise.all([
				ec2.health().catch(() => null),
				recentEc2Placements(windowMs).catch(() => null),
				reads.ec2SlotHoursToday().catch(() => null),
			]);
			return {
				fleet: fleetFromHealth(hosts),
				placementsInWindow: placements,
				// Unknown spend counts as over budget, as placement does.
				spentTodayUsd:
					slotHours === null
						? Number.POSITIVE_INFINITY
						: ec2DailySpendUsd({
								slotHours,
								hostHourlyUsd: settings.hostHourlyUsd,
								slotsPerHost: settings.slotsPerHost,
							}),
				dailyBudgetUsd: settings.dailyBudgetUsd,
				hostHourlyUsd: settings.hostHourlyUsd,
			};
		},
		fleet: async () => {
			if (!placement) return null;
			return fleetFromHealth(await placement.ec2.health().catch(() => null));
		},
		alert: (alert) => alertOwner(alert),
		checkpoint: async (chat) => {
			if (!placement || !workInProgress) return "failed";
			return checkpointForScaleDown(chat, {
				describe: (id) => placement.ec2.describe(id),
				health: () => placement.ec2.health(),
				markSaved: markEc2WorkInProgressSaved,
				save: () => saveEc2WorkInProgress({ ...chat }, workInProgress),
			});
		},
		hosts: async () => {
			if (!placement) return { reachable: 0, unreachable: 0, resident: 0 };
			const hosts = await placement.ec2.health();
			return {
				reachable: hosts.filter((host) => host.health).length,
				unreachable: hosts.filter((host) => !host.health).length,
				resident: hosts.reduce(
					(total, host) => total + (host.health?.workspaces ?? 0),
					0,
				),
			};
		},
	});
}
