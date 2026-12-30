import { Effect } from "effect";
import { ec2WorkspacesAllowedFor } from "#/domain/machine-provider";
import type { MachineSizeId } from "#/domain/machine-size";
import { WORKSPACE_OVERFLOW } from "#/domain/workspace-placement";
import { loadTenantProjectCheckout } from "#/server/services/project-workspace";
import {
	decideNewMachinePlacement,
	ec2CheckoutOf,
	type NewSessionMachinePlacement,
	type PlacementReads,
	placeNewSessionMachine,
	predictFreestyleSkipped,
} from "#/server/services/workspace-placement";
import { startAfterResponse } from "../after-response";
import { saveAgentSessionEc2Machine } from "../agent-sessions";
import { database } from "../database";
import {
	latestRunningObservation,
	latestStorageObservation,
	releaseFreestylePlacement,
	reserveFreestylePlacement,
} from "../freestyle/storage-guard";
import { githubInstallationAccessToken } from "../github/installation-token";
import {
	createEc2WorkspaceMachines,
	type Ec2WorkspaceMachines,
	ec2WorkspaceResources,
} from "./client";
import { ec2WorkspaceHostConfig } from "./live";

type PlacementSettings = {
	readonly YTIMESY_EC2_WORKSPACES?: string;
	readonly YTIMESY_EC2_WORKSPACE_USERS?: string;
	readonly YTIMESY_EC2_PREFER_USERS?: string;
	readonly YTIMESY_EC2_WORKSPACE_HOSTS?: string;
	readonly YTIMESY_WORKSPACE_HOST_SIGNING_KEY?: string;
	readonly YTIMESY_WORKSPACE_HOSTS_FROM_DATABASE?: string;
	readonly BETTER_AUTH_SECRET?: string;
	readonly YTIMESY_EC2_HOST_HOURLY_USD?: string;
	readonly YTIMESY_EC2_SLOTS_PER_HOST?: string;
	readonly YTIMESY_EC2_DAILY_BUDGET_USD?: string;
	readonly YTIMESY_FREESTYLE_DAILY_ALLOWANCE_USD?: string;
	readonly YTIMESY_USER_RUNNING_CEILING?: string;
	readonly YTIMESY_EC2_FIRST?: string;
	readonly YTIMESY_EC2_BUILDS?: string;
};

const DEFAULT_HOST_HOURLY_USD = WORKSPACE_OVERFLOW.ec2HostHourlyUsd;
const DEFAULT_SLOTS_PER_HOST = WORKSPACE_OVERFLOW.ec2SlotsPerHost;

function positiveNumber(value: string | undefined, fallback: number) {
	const parsed = Number(value);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

async function ec2RunningOfUser(userId: string) {
	const result = await database().query<{ n: number }>(
		`/* ec2RunningOfUser */ select count(*)::int n from agent_session
		 where user_id=$1 and machine_provider='ec2' and provider_ref is not null
		 and turn_status='running'`,
		[userId],
	);
	return result.rows[0]?.n ?? 0;
}

/**
 * An approximation of today's (UTC) EC2 slot-hours: each EC2 chat counts as
 * alive from its creation (or midnight) to its last update. There is no
 * per-workspace ledger yet, so a workspace left running long after its
 * chat's last write is undercounted, and one paused early is overcounted.
 */
async function ec2SlotHoursToday() {
	const result = await database().query<{ hours: number }>(
		`/* ec2SlotHoursToday */ select coalesce(sum(greatest(0, extract(epoch from
		   least(updated_at, now()) - greatest(created_at, date_trunc('day', now() at time zone 'utc') at time zone 'utc')
		 ))) / 3600, 0)::float8 hours
		 from agent_session
		 where machine_provider='ec2' and provider_ref is not null
		 and updated_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`,
	);
	return Number(result.rows[0]?.hours ?? 0);
}

/**
 * Today's (UTC) metered Freestyle machine spend in dollars, every user: settled reservations at what they consumed,
 * open ones (machines still running) at the amount held. Asked only when YTIMESY_FREESTYLE_DAILY_ALLOWANCE_USD is set.
 */
async function freestyleSpentTodayUsd() {
	const result = await database().query<{ usd: number }>(
		`/* freestyleSpentTodayUsd */ select coalesce(sum(coalesce(consumed_micro_usd, reserved_micro_usd)), 0)::float8 / 1e6 usd
		 from infrastructure_usage_reservation
		 where created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`,
	);
	return Number(result.rows[0]?.usd ?? 0);
}

/** The user's own project's template name; only this user's workspace row for this project is read. */
export async function ec2TemplateOfProject(userId: string, projectId: string) {
	const result = await database().query<{ ec2_template: string | null }>(
		`/* ec2TemplateOfProject */ select ec2_template from workspace
		 where user_id=$1 and project_id=$2 and status='ready'`,
		[userId, projectId],
	);
	return result.rows[0]?.ec2_template ?? null;
}

/**
 * Rebuilds a project's template (an old one still serves chats meanwhile).
 * At most one rebuild per workspace every 6 hours, and only where setup
 * builds run on EC2 (YTIMESY_EC2_BUILDS), so a Freestyle build is not wasted.
 */
export async function refreshStaleTemplate(
	userId: string,
	projectId: string,
	env: { readonly YTIMESY_EC2_BUILDS?: string } = process.env,
) {
	if (!["1", "true"].includes((env.YTIMESY_EC2_BUILDS ?? "").trim())) return;
	const result = await database().query<{ id: string }>(
		`/* refreshStaleTemplate */ select w.id from workspace w
		 where w.user_id=$1 and w.project_id=$2 and w.status='ready'
		 and not exists (select 1 from environment_build b
		   where b.workspace_id=w.id and b.created_at > now() - interval '6 hours')`,
		[userId, projectId],
	);
	const workspaceId = result.rows[0]?.id;
	if (!workspaceId) return;
	const workspaces = await import("#/server/services/workspaces");
	await Effect.runPromise(
		workspaces.rebuildProjectWorkspace(userId, workspaceId),
	);
}

let placementClient: { key: string; client: Ec2WorkspaceMachines } | undefined;
/** One client per isolate and configuration, so its 10 s health cache is shared. */
export function placementEc2Client(config: {
	hosts: readonly string[];
	listHosts?: () => Promise<readonly string[]>;
	signingKey: string;
}) {
	const key = JSON.stringify(config);
	if (placementClient?.key !== key)
		placementClient = { key, client: createEc2WorkspaceMachines(config) };
	return placementClient.client;
}

/** The clients, reads and settings placement uses, or undefined with no EC2 hosts configured. */
export function ec2PlacementContext(env: PlacementSettings = process.env) {
	const config = ec2WorkspaceHostConfig(env);
	if (!config) return undefined;
	const ec2 = placementEc2Client(config);
	const reads: PlacementReads = {
		running: latestRunningObservation,
		reserveFreestyle: reserveFreestylePlacement,
		releaseFreestyle: releaseFreestylePlacement,
		storage: latestStorageObservation,
		ec2RunningOfUser,
		ec2SlotHoursToday,
		freestyleSpentTodayUsd,
		// The client caches health for 10 s: an answer at most that old.
		ec2HostHealth: ec2.health,
	};
	const allowance = Number(env.YTIMESY_FREESTYLE_DAILY_ALLOWANCE_USD);
	const settings = {
		...(Number.isFinite(allowance) && allowance > 0
			? { freestyleDailyAllowanceUsd: allowance }
			: {}),
		hostHourlyUsd: positiveNumber(
			env.YTIMESY_EC2_HOST_HOURLY_USD,
			DEFAULT_HOST_HOURLY_USD,
		),
		slotsPerHost: positiveNumber(
			env.YTIMESY_EC2_SLOTS_PER_HOST,
			DEFAULT_SLOTS_PER_HOST,
		),
		dailyBudgetUsd: positiveNumber(
			env.YTIMESY_EC2_DAILY_BUDGET_USD,
			WORKSPACE_OVERFLOW.ec2DailyBudgetUsd,
		),
		userRunningCeiling: positiveNumber(
			env.YTIMESY_USER_RUNNING_CEILING,
			WORKSPACE_OVERFLOW.userRunningCeiling,
		),
	};
	return { ec2, reads, settings };
}

/**
 * The turn path's placement of a new chat machine, or undefined when this
 * deployment has no EC2 hosts and signing key configured (nothing changes).
 * Placement itself is off unless YTIMESY_EC2_WORKSPACES is on and the user is
 * in YTIMESY_EC2_WORKSPACE_USERS; off, it reads nothing and answers Freestyle.
 */
export function ec2SessionMachinePlacement(
	env: PlacementSettings = process.env,
): NewSessionMachinePlacement | undefined {
	const context = ec2PlacementContext(env);
	if (!context) return undefined;
	const { ec2, reads, settings } = context;
	return (session) =>
		placeNewSessionMachine(session, {
			decide: (userId, avoidFreestyle) =>
				decideNewMachinePlacement({
					userId,
					...(avoidFreestyle ? { freestyleFull: true } : {}),
					ec2: { ...settings, ...ec2WorkspacesAllowedFor(env, userId) },
					reads,
				}),
			ec2,
			template: ({ userId, projectId }) =>
				ec2TemplateOfProject(userId, projectId),
			refreshTemplate: async ({ userId, projectId }) => {
				if (
					!startAfterResponse(() =>
						refreshStaleTemplate(userId, projectId, env),
					)
				)
					await refreshStaleTemplate(userId, projectId, env);
			},
			checkout: async ({ userId, projectId, id }) => {
				const checkout = await Effect.runPromise(
					loadTenantProjectCheckout({ userId, projectId, sessionId: id }),
				);
				if (!checkout) return null;
				// Read-only, this repository only, about an hour: for the clone alone.
				const token = await githubInstallationAccessToken(
					checkout.installationId,
					{ repositoryNames: [checkout.name], contents: "read" },
				);
				return ec2CheckoutOf(checkout, token);
			},
			saveEc2Machine: async (sessionId, providerRef) => {
				if (!(await saveAgentSessionEc2Machine(sessionId, providerRef)))
					throw new Error(
						"This chat's machine was just bound by another turn; retrying.",
					);
			},
		});
}

/**
 * For a new chat's prewarm: true when placement at the first turn would put
 * the chat on EC2 (read-only, no reservation). False without EC2 hosts, when
 * the chat's machine size does not fit one EC2 slot (it stays on Freestyle),
 * or when any read fails.
 */
export async function predictFreestyleSkippedFor(
	userId: string,
	size?: MachineSizeId,
	env: PlacementSettings = process.env,
	exact = false,
) {
	const context = ec2PlacementContext(env);
	if (!context) return false;
	if (
		ec2WorkspaceResources(size).memoryMiB > WORKSPACE_OVERFLOW.ec2SlotMemoryMiB
	)
		return false;
	return predictFreestyleSkipped({
		userId,
		ec2: { ...context.settings, ...ec2WorkspacesAllowedFor(env, userId) },
		reads: context.reads,
		exact,
	});
}
