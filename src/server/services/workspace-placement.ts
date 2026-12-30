import { agentSessionMachineSlug } from "#/domain/agent-session";
import {
	ec2TemplateBuiltAt,
	isEc2TemplateOfProject,
	templateIsStale,
} from "#/domain/ec2-template";
import type { WorkspaceId } from "#/domain/ids";
import type { MachineSizeId } from "#/domain/machine-size";
import { PLATFORM_LIMITS } from "#/domain/platform-limits";
import { storageLevel } from "#/domain/storage-retention";
import {
	ec2DailySpendUsd,
	estimateFreestyleLoad,
	type Placement,
	type PlacementInput,
	placeWorkspace,
	runningCountForPlacement,
	WORKSPACE_OVERFLOW,
} from "#/domain/workspace-placement";
import {
	type Ec2WorkspaceCheckout,
	type Ec2WorkspaceCreate,
	type Ec2WorkspaceHealth,
	ec2WorkspaceResources,
	roomiestHost,
} from "../adapters/ec2-workspace/client";
import {
	FLEET_OBSERVATION_FRESH_MS,
	type FleetRunningObservation,
	type FleetStorageObservation,
	STORAGE_FULL_MESSAGE,
	userRunningDecision,
	WORKSPACES_BUSY_MESSAGE,
} from "../adapters/freestyle/storage-guard";

/** What placement reads; each may fail, and a failure counts as unknown. */
export type PlacementReads = {
	readonly running: () => Promise<FleetRunningObservation | null>;
	readonly storage: () => Promise<FleetStorageObservation | null>;
	/** The user's EC2 chats with a running turn. */
	readonly ec2RunningOfUser: (userId: string) => Promise<number>;
	/** Slot-hours of EC2 workspaces alive today (an approximation, see placement-live.ts). */
	readonly ec2SlotHoursToday: () => Promise<number>;
	/** Today's (UTC) metered Freestyle machine spend in dollars, all users; asked only when an allowance is set. */
	readonly freestyleSpentTodayUsd?: () => Promise<number>;
	/**
	 * Records one Freestyle placement and answers how many were recorded since
	 * the observation at `observedAt` (this one included), atomically: each
	 * concurrent caller gets a different number. Without it, nothing is counted.
	 */
	readonly reserveFreestyle?: (observedAt: Date) => Promise<number>;
	/** Gives a reservation back when the decision was not Freestyle after all. */
	readonly releaseFreestyle?: (observedAt: Date) => Promise<void>;
	readonly ec2HostHealth: () => Promise<
		readonly { host: string; health: Ec2WorkspaceHealth | null }[]
	>;
};

export type Ec2PlacementSettings = {
	/** Daily Freestyle allowance in dollars (YTIMESY_FREESTYLE_DAILY_ALLOWANCE_USD); absent or 0: none. */
	readonly freestyleDailyAllowanceUsd?: number;
	readonly enabled: boolean;
	readonly userAllowed: boolean;
	readonly preferred?: boolean;
	readonly hostHourlyUsd: number;
	readonly slotsPerHost: number;
	/** The day's EC2 spend ceiling; default WORKSPACE_OVERFLOW.ec2DailyBudgetUsd. */
	readonly dailyBudgetUsd?: number;
	/** One user's running machines across providers; default WORKSPACE_OVERFLOW.userRunningCeiling. */
	readonly userRunningCeiling?: number;
};

type QueueReason = Extract<Placement, { provider: "queue" }>["reason"];

/** The guards' own calm, retried messages, so a queued chat reads the same as before placement. */
export function placementQueueMessage(reason: QueueReason) {
	return reason === "freestyle-storage"
		? STORAGE_FULL_MESSAGE
		: WORKSPACES_BUSY_MESSAGE;
}

export function ec2CheckoutOf(
	checkout: { readonly fullName: string; readonly branch: string },
	token: string,
): Ec2WorkspaceCheckout {
	return {
		url: `https://github.com/${checkout.fullName}.git`,
		ref: checkout.branch,
		token,
	};
}

function freshOrNull<T extends { at: Date }>(observation: T | null, now: Date) {
	if (!observation) return null;
	return now.getTime() - observation.at.getTime() > FLEET_OBSERVATION_FRESH_MS
		? null
		: observation;
}

function placementStorage(
	observation: FleetStorageObservation | null,
): PlacementInput["storage"] {
	if (!observation) return null;
	const level = storageLevel(observation.fraction);
	return level === "ok" || level === "full" ? level : "high";
}

/** Whether today's Freestyle spend has reached the allowance; false when there is none or the spend is unknown. */
async function freestyleAllowanceSpent(
	ec2: Ec2PlacementSettings,
	reads: PlacementReads,
) {
	const allowance = ec2.freestyleDailyAllowanceUsd;
	if (!allowance || allowance <= 0 || !reads.freestyleSpentTodayUsd)
		return false;
	const spent = await unknownOnFailure(
		"freestyleSpentTodayUsd",
		reads.freestyleSpentTodayUsd,
	);
	return spent !== null && spent >= allowance;
}

async function unknownOnFailure<T>(name: string, read: () => Promise<T>) {
	try {
		return await read();
	} catch (error) {
		console.warn("Workspace placement could not read; counting it unknown.", {
			read: name,
			error: error instanceof Error ? error.message : String(error),
		});
		return null;
	}
}

function ec2StateOf(
	ec2: Ec2PlacementSettings,
	health: Awaited<ReturnType<PlacementReads["ec2HostHealth"]>> | null,
	slotHours: number | null,
): PlacementInput["ec2"] {
	return {
		enabled: ec2.enabled,
		userAllowed: ec2.userAllowed,
		preferred: ec2.preferred ?? false,
		dailyBudgetUsd: ec2.dailyBudgetUsd,
		healthy: health !== null && roomiestHost(health) !== null,
		spentTodayUsd:
			slotHours === null
				? Number.POSITIVE_INFINITY
				: ec2DailySpendUsd({
						slotHours,
						hostHourlyUsd: ec2.hostHourlyUsd,
						slotsPerHost: ec2.slotsPerHost,
					}),
	};
}

/**
 * Read-only guess, used by a new chat's prewarm and by the choice of where its
 * first turn runs (`exact`: placement's own cap, without the prewarm's margin),
 * that placement at the
 * first turn would NOT choose Freestyle: it reads the same observations and
 * limits as decideNewMachinePlacement and feeds the same placeWorkspace, but
 * reserves nothing, creates nothing and never throws. True only when EC2
 * would take the chat. A missing, failed or stale observation counts as
 * unknown (no overflow evidence), so the answer is false and the chat is
 * prewarmed as before. A wrong answer costs a slower first start or a copy
 * the sweep deletes; the first turn decides again on its own.
 */
export async function predictFreestyleSkipped(input: {
	readonly userId: string;
	readonly ec2: Ec2PlacementSettings;
	readonly reads: PlacementReads;
	readonly now?: Date;
	readonly exact?: boolean;
}): Promise<boolean> {
	const { userId, ec2, reads } = input;
	if (!ec2.enabled || !ec2.userAllowed) return false;
	const now = input.now ?? new Date();
	const [running, storage, ec2Running, slotHours, health, allowanceSpent] =
		await Promise.all([
			unknownOnFailure("running", reads.running),
			unknownOnFailure("storage", reads.storage),
			unknownOnFailure("ec2RunningOfUser", () =>
				reads.ec2RunningOfUser(userId),
			),
			unknownOnFailure("ec2SlotHoursToday", reads.ec2SlotHoursToday),
			unknownOnFailure("ec2HostHealth", reads.ec2HostHealth),
			freestyleAllowanceSpent(ec2, reads),
		]);
	const fleet = freshOrNull(running, now);
	const freshStorage = freshOrNull(storage, now);
	let platformRunning: number | null = null;
	if (fleet)
		platformRunning = runningCountForPlacement(
			fleet.platformRunning,
			now.getTime() - (fleet.platformRunningAt ?? fleet.at).getTime(),
		).platformRunning;
	const load = estimateFreestyleLoad({
		storageFraction: freshStorage?.fraction ?? null,
		observedMachines: freshStorage?.vmCount ?? null,
		totalMachines: fleet?.totalMachines ?? null,
		reserved: 0,
	});
	// Prewarm is only an optimization, so it stops earlier than placement overflows (see prewarmSkipRunning):
	// when Freestyle is already moderately busy, ask placement as if it were at its soft cap.
	const busy =
		!input.exact &&
		((platformRunning !== null &&
			platformRunning >= PLATFORM_LIMITS.prewarmSkipRunning) ||
			(load.totalMachines !== null &&
				load.totalMachines >= PLATFORM_LIMITS.prewarmSkipMachines) ||
			(load.storageFraction !== null &&
				load.storageFraction >= PLATFORM_LIMITS.prewarmSkipStorageFraction));
	const placement = placeWorkspace({
		platformRunning: busy
			? Math.max(platformRunning ?? 0, WORKSPACE_OVERFLOW.freestyleSoftCap)
			: platformRunning,
		storage: placementStorage(freshStorage),
		storageFraction: load.storageFraction,
		totalMachines: load.totalMachines,
		userDecision: fleet ? userRunningDecision(fleet, userId) : "start",
		userRunningTotal:
			(fleet?.runningByUser[userId]?.machines ?? 0) + (ec2Running ?? 0),
		freestyleAllowanceSpent: allowanceSpent,
		...(ec2.userRunningCeiling
			? { userRunningCeiling: ec2.userRunningCeiling }
			: {}),
		ec2: ec2StateOf(ec2, health, slotHours),
	});
	return placement.provider === "ec2";
}

/**
 * Where a new chat machine of this user starts. With EC2 off (or the user not
 * in the rollout) nothing is read and the answer is plain Freestyle, so the
 * admission guards decide exactly as before. An unknown EC2 spend or host
 * health keeps EC2 out of reach (today's behaviour), never the user.
 */
export async function decideNewMachinePlacement(input: {
	readonly userId: string;
	readonly ec2: Ec2PlacementSettings;
	readonly reads: PlacementReads;
	readonly now?: Date;
	/** Freestyle just refused a machine at its running cap: treat it as full. */
	readonly freestyleFull?: boolean;
	/** One JSON line per placement that used a count older than the guard's bound near the cap. */
	readonly log?: (line: string) => void;
}): Promise<Placement> {
	const { userId, ec2, reads } = input;
	if (!ec2.enabled) return { provider: "freestyle", reason: "ec2-off" };
	if (!ec2.userAllowed)
		return { provider: "freestyle", reason: "user-not-in-rollout" };
	const now = input.now ?? new Date();
	const [running, storage, ec2Running, slotHours, health, allowanceSpent] =
		await Promise.all([
			unknownOnFailure("running", reads.running),
			unknownOnFailure("storage", reads.storage),
			unknownOnFailure("ec2RunningOfUser", () =>
				reads.ec2RunningOfUser(userId),
			),
			unknownOnFailure("ec2SlotHoursToday", reads.ec2SlotHoursToday),
			unknownOnFailure("ec2HostHealth", reads.ec2HostHealth),
			freestyleAllowanceSpent(ec2, reads),
		]);
	const fleet = freshOrNull(running, now);
	let platformRunning: number | null = null;
	let reservedAt: Date | null = null;
	let reservedBefore = 0;
	if (fleet) {
		const observedAt = fleet.platformRunningAt ?? fleet.at;
		const ageMs = now.getTime() - observedAt.getTime();
		let reserved = 0;
		if (reads.reserveFreestyle && !input.freestyleFull) {
			try {
				// This placement's own reservation is not counted against itself.
				reserved = Math.max(0, (await reads.reserveFreestyle(observedAt)) - 1);
				reservedAt = observedAt;
			} catch (error) {
				console.warn("Freestyle reservation failed; placing without it.", {
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
		reservedBefore = reserved;
		const counted = runningCountForPlacement(
			fleet.platformRunning,
			ageMs,
			reserved,
		);
		platformRunning = counted.platformRunning;
		if (counted.staleNearCap)
			(input.log ?? console.log)(
				JSON.stringify({
					event: "machine.placement.stale-count",
					count: fleet.platformRunning,
					ageSeconds: Math.round(ageMs / 1000),
					usedAs: counted.platformRunning,
				}),
			);
	}
	if (input.freestyleFull)
		platformRunning = Math.max(
			platformRunning ?? 0,
			WORKSPACE_OVERFLOW.freestyleSoftCap,
		);
	const freshStorage = freshOrNull(storage, now);
	// The "full" refusal stays on the observed fraction; the overflow lines use
	// the estimate with this burst's placements added.
	const load = estimateFreestyleLoad({
		storageFraction: freshStorage?.fraction ?? null,
		observedMachines: freshStorage?.vmCount ?? null,
		totalMachines: fleet?.totalMachines ?? null,
		reserved: reservedBefore,
	});
	const placement = placeWorkspace({
		platformRunning,
		storage: placementStorage(freshStorage),
		storageFraction: load.storageFraction,
		totalMachines: load.totalMachines,
		userDecision: fleet ? userRunningDecision(fleet, userId) : "start",
		userRunningTotal:
			(fleet?.runningByUser[userId]?.machines ?? 0) + (ec2Running ?? 0),
		freestyleAllowanceSpent: allowanceSpent,
		...(ec2.userRunningCeiling
			? { userRunningCeiling: ec2.userRunningCeiling }
			: {}),
		ec2: ec2StateOf(ec2, health, slotHours),
	});
	// Only a placement that stays on Freestyle keeps its reservation.
	if (reservedAt && placement.provider !== "freestyle")
		await reads.releaseFreestyle?.(reservedAt).catch(() => undefined);
	return placement;
}

/**
 * Where a project's setup build runs: EC2 when a new chat of this user would
 * be placed there (same rule, same budget and health reads), else Freestyle as
 * before. A queued answer is Freestyle too: builds never wait on placement.
 */
export async function decideEnvironmentBuildProvider(
	input: Parameters<typeof decideNewMachinePlacement>[0],
): Promise<"ec2" | "freestyle"> {
	const placement = await decideNewMachinePlacement(input);
	return placement.provider === "ec2" ? "ec2" : "freestyle";
}

export type NewSessionMachine = {
	readonly id: string;
	readonly userId: string;
	readonly projectId: string;
	readonly machineSize?: MachineSizeId;
	/** Freestyle refused this chat's machine at its running cap: place it elsewhere. */
	readonly avoidFreestyle?: boolean;
};

/** Places a chat that has no machine yet; null leaves it to today's Freestyle copy. */
export type NewSessionMachinePlacement = (
	session: NewSessionMachine,
) => Promise<{ readonly providerRef: string } | null>;

export type SessionMachinePlacementDeps = {
	readonly decide: (
		userId: string,
		avoidFreestyle?: boolean,
	) => Promise<Placement>;
	readonly ec2: {
		readonly createWorkspace: (
			request: Ec2WorkspaceCreate,
		) => Promise<WorkspaceId>;
	};
	/** The repository and branch to clone, with a short-lived read token; null for a chat without one. */
	readonly checkout: (
		session: NewSessionMachine,
	) => Promise<Ec2WorkspaceCheckout | null>;
	/** Names the machine on the chat together with machine_provider='ec2'. */
	readonly saveEc2Machine: (
		sessionId: string,
		providerRef: string,
	) => Promise<void>;
	/**
	 * The name of the chat's project's template image, or null. Looked up for
	 * this user's own project only; a name not derived from the chat's project
	 * is ignored, so one project's files never start another's chat.
	 */
	readonly template?: (session: NewSessionMachine) => Promise<string | null>;
	/**
	 * Asked (not waited for) when the chat starts from an old template: rebuild
	 * the project's template. Its failure never touches the chat.
	 */
	readonly refreshTemplate?: (session: NewSessionMachine) => Promise<void>;
	readonly now?: () => Date;
	readonly log?: (line: string) => void;
};

/** A template for this chat, or null: any failure or foreign name means the base image and a normal checkout. */
async function templateFor(
	session: NewSessionMachine,
	lookup: SessionMachinePlacementDeps["template"],
) {
	if (!lookup) return null;
	try {
		const name = await lookup(session);
		if (!name) return null;
		if (!isEc2TemplateOfProject(name, session.projectId)) {
			console.warn("A template of another project was refused.", {
				session: session.id,
			});
			return null;
		}
		return name;
	} catch (error) {
		console.warn(
			"The project's template could not be read; using the base image.",
			{
				session: session.id,
				error: error instanceof Error ? error.message : String(error),
			},
		);
		return null;
	}
}

/**
 * Logs one machine.placement line, then: Freestyle → null (the caller copies
 * the project's template as before, with its guards); queue → throws the
 * guards' calm message; EC2 → creates the workspace with the checkout and
 * saves it on the chat. A checkout or create that fails before anything is
 * saved falls back to Freestyle (logged), where the guards still apply. A
 * created workspace whose save then fails throws: the retry finds the same
 * workspace by slug (create is idempotent on the host).
 */
export async function placeNewSessionMachine(
	session: NewSessionMachine,
	deps: SessionMachinePlacementDeps,
) {
	const decided = await deps.decide(session.userId, session.avoidFreestyle);
	// A machine size larger than one EC2 slot stays on Freestyle, at its size.
	const placement: Placement =
		decided.provider === "ec2" &&
		ec2WorkspaceResources(session.machineSize).memoryMiB >
			WORKSPACE_OVERFLOW.ec2SlotMemoryMiB
			? { provider: "freestyle", reason: "machine-size-over-ec2-slot" }
			: decided;
	(deps.log ?? console.log)(
		JSON.stringify({
			event: "machine.placement",
			session: session.id,
			provider: placement.provider,
			reason: placement.reason,
		}),
	);
	if (placement.provider === "queue")
		throw new Error(placementQueueMessage(placement.reason));
	if (placement.provider === "freestyle") return null;
	let providerRef: WorkspaceId;
	try {
		const checkout = await deps.checkout(session);
		const template = await templateFor(session, deps.template);
		const create = (withTemplate: boolean) =>
			deps.ec2.createWorkspace({
				id: agentSessionMachineSlug(session.id),
				...ec2WorkspaceResources(session.machineSize),
				...(checkout ? { checkout } : {}),
				...(withTemplate && template ? { template } : {}),
			});
		if (
			template &&
			deps.refreshTemplate &&
			templateIsStale(
				ec2TemplateBuiltAt(template),
				(deps.now ?? (() => new Date()))(),
			)
		)
			void deps.refreshTemplate(session).catch((error: unknown) => {
				console.warn("The stale template could not be refreshed.", {
					session: session.id,
					error: error instanceof Error ? error.message : String(error),
				});
			});
		try {
			providerRef = await create(true);
		} catch (error) {
			if (!template) throw error;
			// A template that cannot start the chat (image gone, host trouble):
			// the base image and a normal checkout, never a failed chat.
			console.warn(
				"The template could not start the chat; using the base image.",
				{
					session: session.id,
					error: error instanceof Error ? error.message : String(error),
				},
			);
			providerRef = await create(false);
		}
	} catch (error) {
		console.warn("The EC2 workspace could not be made; using Freestyle.", {
			session: session.id,
			error: error instanceof Error ? error.message : String(error),
		});
		return null;
	}
	await deps.saveEc2Machine(session.id, providerRef);
	return { providerRef };
}
