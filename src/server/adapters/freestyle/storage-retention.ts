import { Effect } from "effect";
import { Freestyle } from "freestyle";
import type { OwnerAlert } from "#/domain/owner-alerts";
import {
	machinesOverSavedCap,
	PLATFORM_LIMITS,
} from "#/domain/platform-limits";
import {
	type CheckpointSession,
	type EvictionCandidate,
	FREESTYLE_STORAGE_QUOTA_GIB,
	IDLE_WORKSPACE_HOURS,
	leastRecentlyUsedEviction,
	needsLeastRecentlyUsedEviction,
	storageAlert,
	storageLevel,
	storageUsage,
} from "#/domain/storage-retention";
import { NOT_CANARY_CHAT } from "../canary-chat";
import { PARTIAL_COPY_PREFIX } from "../checkpoints/records";
import { database } from "../database";
import { alertOwner } from "../owner-alerts";
import { readFreestyleApiKey } from "./api-key";
import { boundedFreestyleFetch } from "./bounded-fetch";
import { deleteUnusedVm } from "./delete-vm";
import { makeRoomAtMostEvery } from "./machine-failure";

const HOUR_MS = 3_600_000;

type SweepVm = {
	id: string;
	state: string;
	resources: { storage: number };
	lastNetworkActivity?: string | null;
};

export type SweepDeps = {
	now: Date;
	quotaGiB: number;
	listVms: () => Promise<SweepVm[]>;
	snapshotCount: () => Promise<number>;
	/** VM ids of chats with no running or queued turn, not canary, idle and recoverable. */
	idleChatMachines: () => Promise<string[]>;
	/** VM ids of failed environment builds nothing refers to any more. */
	staleBuildMachines: () => Promise<string[]>;
	/** VM ids beyond a user's saved-machine cap: their oldest settled, pushed machines (platform-limits.ts). */
	overSavedCapMachines?: () => Promise<string[]>;
	/** Settled chat machines that may go near the storage or saved caps; asked only then. */
	evictionCandidates?: () => Promise<EvictionCandidate[]>;
	/** Starts checkpoint captures, oldest machine first, so those machines may go on a later run. */
	captureCheckpoints?: (sessions: CheckpointSession[]) => Promise<unknown>;
	destroyVm: (id: string) => Promise<void>;
	markBuildReleased: (id: string) => Promise<void>;
	alert: (alert: OwnerAlert) => Promise<unknown>;
};

/**
 * Scheduled storage retention. Every step is independent and best effort: a
 * failing query, delete or alert never stops the others or fails the job
 * (bookkeeping never blocks the user). The database names what may go; the
 * provider's own last activity and state must agree before anything is deleted.
 */
export async function sweepStorage(deps: SweepDeps) {
	const cutoff = deps.now.getTime() - IDLE_WORKSPACE_HOURS * HOUR_MS;
	let vms = await deps.listVms();
	let snapshotCount: Promise<number> | undefined;
	const snapshots = () => {
		snapshotCount ??= deps.snapshotCount();
		return snapshotCount;
	};
	const result = {
		deletedIdle: 0,
		deletedBuilds: 0,
		deletedOverCap: 0,
		deletedLeastRecentlyUsed: 0,
		checkpointsRequested: 0,
		level: "ok" as ReturnType<typeof storageLevel>,
	};

	const remove = async (
		ids: string[],
		onlyIdle: boolean,
		releasesBuild = !onlyIdle,
	) => {
		let deleted = 0;
		for (const id of ids) {
			const vm = vms.find((candidate) => candidate.id === id);
			if (!vm || vm.state === "running") continue;
			const last = vm.lastNetworkActivity
				? new Date(vm.lastNetworkActivity).getTime()
				: 0;
			if (onlyIdle && last > cutoff) continue;
			try {
				await deps.destroyVm(id);
				if (releasesBuild) await deps.markBuildReleased(id);
				deleted += 1;
				vms = vms.filter((candidate) => candidate.id !== id);
			} catch {
				console.warn(
					"Storage retention could not delete a machine; retried next run.",
				);
			}
		}
		return deleted;
	};

	try {
		result.deletedIdle = await remove(await deps.idleChatMachines(), true);
	} catch {
		console.warn("Storage retention: idle chat sweep failed.");
	}
	try {
		result.deletedOverCap = await remove(
			(await deps.overSavedCapMachines?.()) ?? [],
			false,
		);
	} catch {
		console.warn("Storage retention: saved-cap sweep failed.");
	}
	try {
		result.deletedBuilds = await remove(await deps.staleBuildMachines(), false);
	} catch {
		console.warn("Storage retention: stale build sweep failed.");
	}
	let capture: CheckpointSession[] = [];
	try {
		const fleet = {
			vms,
			snapshotCount: await snapshots(),
			quotaGiB: deps.quotaGiB,
		};
		if (needsLeastRecentlyUsedEviction(fleet) && deps.evictionCandidates) {
			const plan = leastRecentlyUsedEviction({
				...fleet,
				candidates: await deps.evictionCandidates(),
			});
			capture = plan.capture;
			result.deletedLeastRecentlyUsed = await remove(plan.evict, false, false);
		}
	} catch {
		console.warn("Storage retention: least recently used eviction failed.");
	}
	try {
		if (capture.length && deps.captureCheckpoints) {
			await deps.captureCheckpoints(capture);
			result.checkpointsRequested = capture.length;
		}
	} catch {
		console.warn("Storage retention: eviction checkpoint captures failed.");
	}
	try {
		const usage = storageUsage(vms, await snapshots(), deps.quotaGiB);
		result.level = storageLevel(usage.fraction);
		const alert = storageAlert(
			result.level,
			usage.usedGiB,
			usage.quotaGiB,
			deps.now,
		);
		if (alert) await deps.alert(alert);
	} catch {
		console.warn("Storage retention: usage alert failed.");
	}
	return result;
}

/**
 * The minute pass: only the cheap trigger check and the deletes of machines
 * whose every chat already has a checkpoint taken on that machine. It never
 * captures (a capture wakes a machine; that stays on the 5-minute pass), and
 * it asks the database only once storage or the saved count passes the
 * threshold. Never throws.
 */
export async function sweepEvictionDeleteOnly(
	deps: Pick<
		SweepDeps,
		| "quotaGiB"
		| "listVms"
		| "snapshotCount"
		| "evictionCandidates"
		| "destroyVm"
	>,
) {
	let deleted = 0;
	try {
		const vms = await deps.listVms();
		const fleet = {
			vms,
			snapshotCount: await deps.snapshotCount(),
			quotaGiB: deps.quotaGiB,
		};
		if (!deps.evictionCandidates || !needsLeastRecentlyUsedEviction(fleet))
			return { deleted };
		const plan = leastRecentlyUsedEviction({
			...fleet,
			candidates: await deps.evictionCandidates(),
			deleteOnly: true,
		});
		for (const id of plan.evict) {
			// The provider's own state must agree: never a running machine.
			if (vms.find((vm) => vm.id === id)?.state !== "paused") continue;
			try {
				await deps.destroyVm(id);
				deleted += 1;
			} catch {
				console.warn(
					"Storage eviction could not delete a machine; retried next run.",
				);
			}
		}
	} catch {
		console.warn("Storage eviction (delete-only) failed.");
	}
	return { deleted };
}

/** SQL over agent_session `s`: no running or queued turn. */
const CHAT_SETTLED =
	"s.turn_status not in ('running','queued') and s.status not in ('running','queued')";
/** SQL over `s`: a workspace checkpoint newer than the chat's last change, taken on this very machine (the recovery path). */
const CHECKPOINT_ON_THIS_MACHINE =
	"exists (select 1 from session_checkpoint c where c.session_id=s.id and c.executor_id=s.provider_ref and c.created_at >= s.updated_at)";
/** SQL over `s`: such a copy, but one that had to leave files out: they are only on the machine. */
const PARTIAL_CHECKPOINT_OF_THIS_MACHINE = `exists (select 1 from session_checkpoint c where c.session_id=s.id and c.executor_id='${PARTIAL_COPY_PREFIX}'||s.provider_ref and c.created_at >= s.updated_at)`;
/** SQL over `s`: the chat's work survives its machine going. */
const CHAT_WORK_SAFE = `(s.archived_at is not null or ${CHECKPOINT_ON_THIS_MACHINE})`;
/** SQL over `s`: the machine is no project's template, no build's and not mid-retention. */
const NOT_TEMPLATE_BUILD_OR_RETAINED = `not exists (select 1 from workspace w where w.provider_ref=s.provider_ref)
		   and not exists (select 1 from environment_build b where b.provider_ref=s.provider_ref)
		   and not exists (select 1 from workspace_retention r where r.vm_id=s.provider_ref and r.phase<>'active')`;

/**
 * Chat machines that may go: every chat bound to the VM is not canary, has no
 * running or queued turn, has not changed for the idle window, and is either
 * archived or has a workspace checkpoint newer than its last change that was
 * taken on this very machine (the recovery path). Template and build machines
 * are never named here.
 */
export async function idleChatMachineIds(hours = IDLE_WORKSPACE_HOURS) {
	const result = await database().query<{ provider_ref: string }>(
		`select s.provider_ref from agent_session s
		 where s.provider_ref like 'vm-%'
		 group by s.provider_ref
		 having bool_and(${NOT_CANARY_CHAT})
		   and bool_and(${CHAT_SETTLED})
		   and bool_and(s.updated_at < now() - make_interval(hours => $1))
		   and bool_and(${CHAT_WORK_SAFE})
		   and ${NOT_TEMPLATE_BUILD_OR_RETAINED}`,
		[hours],
	);
	return result.rows.map((row) => row.provider_ref);
}

/** Failed environment builds older than a day whose machine is still held. */
export async function staleBuildMachineIds() {
	const result = await database().query<{ provider_ref: string }>(
		`select b.provider_ref from environment_build b
		 where b.status='failed' and b.provider_ref is not null and b.provider_released_at is null
		   and b.created_at < now() - interval '1 day'
		   and not exists (select 1 from workspace w where w.provider_ref=b.provider_ref)`,
	);
	return result.rows.map((row) => row.provider_ref);
}

export async function markBuildMachineReleased(vmId: string) {
	await database().query(
		"update environment_build set provider_released_at=now() where provider_ref=$1 and provider_released_at is null",
		[vmId],
	);
}

/**
 * Machines beyond each user's fixed saved ceiling (PLATFORM_LIMITS.savedPerUserMax;
 * pressure is left to least recently used eviction): their oldest settled chat machines whose work is safe (archived, or a
 * checkpoint newer than the chat's last change on this very machine). Never a
 * running or queued turn, a canary, a template or a build VM.
 */
export async function overSavedCapMachineIds() {
	const result = await database().query<{
		user_id: string;
		provider_ref: string;
		hours: string;
		safe: boolean;
	}>(
		`select s.user_id, s.provider_ref,
		   extract(epoch from now() - max(s.updated_at)) / 3600 hours,
		   bool_and(${NOT_CANARY_CHAT} and ${CHAT_SETTLED}
		     and s.parent_session_id is null
		     and ${CHAT_WORK_SAFE}) safe
		 from agent_session s
		 where s.provider_ref like 'vm-%'
		   and ${NOT_TEMPLATE_BUILD_OR_RETAINED}
		 group by s.user_id, s.provider_ref`,
	);
	const byUser = new Map<string, typeof result.rows>();
	for (const row of result.rows)
		byUser.set(row.user_id, [...(byUser.get(row.user_id) ?? []), row]);
	const cap = PLATFORM_LIMITS.savedPerUserMax;
	return [...byUser.values()].flatMap((rows) =>
		machinesOverSavedCap(
			rows.map((row) => ({
				id: row.provider_ref,
				settledAndPushed: row.safe,
				lastActiveHoursAgo: Number(row.hours),
			})),
			cap,
		),
	);
}

/**
 * Machines least recently used eviction may take: every chat on the VM (any
 * user's) is settled, not canary and a root chat (no helper shares it), and
 * the VM is no template, build or retention VM. Stricter than the idle sweep:
 * archived is not enough, every chat needs its checkpoint taken on this VM;
 * the chats that lack one (and are not backing off a failed capture) are
 * returned to be captured instead.
 */
export async function leastRecentlyUsedEvictionCandidates(): Promise<
	EvictionCandidate[]
> {
	const result = await database().query<{
		provider_ref: string;
		checkpointed: boolean;
		sessions_to_capture: CheckpointSession[];
	}>(
		`select s.provider_ref,
		   bool_and(${CHECKPOINT_ON_THIS_MACHINE}) checkpointed,
		   coalesce(json_agg(json_build_object('user_id', s.user_id, 'id', s.id))
		     filter (where not ${CHECKPOINT_ON_THIS_MACHINE}
		       and not ${PARTIAL_CHECKPOINT_OF_THIS_MACHINE}
		       and not exists (select 1 from session_checkpoint_failure f where f.session_id=s.id and f.retry_after>now())),
		     '[]') sessions_to_capture
		 from agent_session s
		 where s.provider_ref like 'vm-%'
		   and ${NOT_TEMPLATE_BUILD_OR_RETAINED}
		 group by s.provider_ref
		 having bool_and(${NOT_CANARY_CHAT} and ${CHAT_SETTLED} and s.parent_session_id is null)`,
	);
	return result.rows.map((row) =>
		row.checkpointed
			? { vmId: row.provider_ref, checkpointed: true }
			: {
					vmId: row.provider_ref,
					checkpointed: false,
					sessionsToCapture: row.sessions_to_capture,
				},
	);
}

export function storageQuotaGiB(
	env: Readonly<Record<string, string | undefined>> = process.env,
) {
	const value = Number(env.YTIMESY_STORAGE_QUOTA_GIB);
	return value > 0 ? value : FREESTYLE_STORAGE_QUOTA_GIB;
}

function freestyleFleetReads(client: Freestyle) {
	return {
		quotaGiB: storageQuotaGiB(),
		listVms: async () => {
			const vms: SweepVm[] = [];
			for (let offset = 0; offset < 10_000; offset += 100) {
				const page = await client.vms.list({ limit: 100, offset });
				vms.push(...page.vms);
				if (offset + page.vms.length >= page.totalCount || !page.vms.length)
					break;
			}
			return vms;
		},
		snapshotCount: async () =>
			(await client.vms.snapshots.list({ limit: 1 })).totalCount,
		destroyVm: (id: string) => deleteUnusedVm(client, id),
	};
}

/** The minute pass and the at-capacity pass (see sweepEvictionDeleteOnly). */
export function runStorageEvictionDeleteOnly(client: Freestyle) {
	return sweepEvictionDeleteOnly({
		...freestyleFleetReads(client),
		evictionCandidates: leastRecentlyUsedEvictionCandidates,
	});
}

export async function runStorageRetention(
	client: Freestyle,
	captureCheckpoints?: SweepDeps["captureCheckpoints"],
) {
	return sweepStorage({
		now: new Date(),
		...freestyleFleetReads(client),
		idleChatMachines: () => idleChatMachineIds(),
		staleBuildMachines: staleBuildMachineIds,
		overSavedCapMachines: overSavedCapMachineIds,
		evictionCandidates: leastRecentlyUsedEvictionCandidates,
		captureCheckpoints,
		markBuildReleased: markBuildMachineReleased,
		alert: (alert) => alertOwner(alert),
	});
}

const evictionForRoomAtMostEvery = makeRoomAtMostEvery(
	PLATFORM_LIMITS.makeRoomIntervalSeconds * 1_000,
);

/**
 * An immediate delete-only eviction pass for a create Freestyle refused as
 * account full (the refusal cannot tell the running, total-machine and disk
 * caps apart). At most one per isolate per makeRoomIntervalSeconds, the same
 * gate as make-room; resolves to how many machines it deleted (0 when the
 * gate is closed or storage and the saved count are under the thresholds).
 */
export function evictFreestyleForRoom(): Promise<number> {
	return evictionForRoomAtMostEvery(async () => {
		const client = new Freestyle({
			apiKey: Effect.runSync(readFreestyleApiKey()),
			fetch: boundedFreestyleFetch(),
		});
		return (await runStorageEvictionDeleteOnly(client)).deleted;
	});
}
