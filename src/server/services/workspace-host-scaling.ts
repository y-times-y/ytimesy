import {
	decideHostScaling,
	type HostScalingConfig,
	nextLowSince,
} from "#/domain/workspace-host-scaling";

/** A chat on an EC2 host whose work tree may not be in its work-in-progress ref yet. */
export type UnsavedEc2Chat = {
	readonly id: string;
	readonly userId: string;
	readonly projectId: string;
	readonly providerRef: string;
};

export type HostScalingState = {
	readonly lowSince: number | null;
	readonly lastWakeAt: number | null;
	readonly lastScaleDownAt: number | null;
};

export type HostScalingDeps = {
	readonly config: HostScalingConfig;
	readonly ec2Configured: boolean;
	readonly now?: () => number;
	/** The last Freestyle running count (storage-guard latestRunningObservation). */
	readonly readRunning: () => Promise<{
		at: Date;
		platformRunning: number;
	} | null>;
	readonly aws: {
		describeGroup(): Promise<{ desired: number; inService: number } | null>;
		setDesired(desired: number): Promise<unknown>;
	};
	readonly state: {
		read(): Promise<HostScalingState>;
		setLowSince(at: number | null): Promise<void>;
		/** Takes the one allowed SetDesiredCapacity of this window; false when another was made inside it. */
		claim(kind: "wake" | "scale-down", minGapMs: number): Promise<boolean>;
	};
	/** An owner-trial user has a chat running or written to within the window. */
	readonly ownerActive: (withinMs: number) => Promise<boolean>;
	readonly chats: {
		/** EC2 chats with a turn running (a turn runs its commands). */
		runningTurns(): Promise<number>;
		/** Chats whose saved work is older than the last write of any chat on their machine, oldest first. */
		unsaved(limit: number): Promise<readonly UnsavedEc2Chat[]>;
	};
	/** Pushes the chat's work tree to its work-in-progress ref (saveEc2WorkInProgress). */
	readonly checkpoint: (
		chat: UnsavedEc2Chat,
	) => Promise<"saved" | "unchanged" | "no-repository" | "failed">;
	/** Hosts answering their health check and the workspaces resident (running) on them. */
	readonly hosts: () => Promise<{
		reachable: number;
		unreachable: number;
		resident: number;
	}>;
	readonly log?: (line: string) => void;
};

/** How many saves one pass makes, in parallel; a stopped workspace is started to be saved. */
export const CHECKPOINTS_PER_PASS = 12;
const CHECKPOINT_PARALLEL = 3;
/** The same hold or skip is logged again after this long. */
const REPEAT_LOG_MS = 15 * 60_000;

export type HostScalingOutcome =
	| "woke"
	| "scaled-to-zero"
	| "held"
	| "skipped"
	| "failed";

/**
 * One pass, run every minute by the origin node that holds the cron tick.
 * Wake: Freestyle's count reached the wake mark (or an owner-trial user is
 * active) and the group is at 0: desired 1. Scale to zero: the count stayed
 * below the low mark for the grace period and the host holds nothing that is
 * not saved: no turn running, every chat's work tree pushed to its
 * work-in-progress ref after its last write, no workspace resident on the
 * host; otherwise the unsaved chats are saved first and the check repeats a
 * minute later. One log line per decision (holds repeat only on change).
 * Never throws.
 */
export function createWorkspaceHostScaler(deps: HostScalingDeps) {
	const now = deps.now ?? Date.now;
	const write = deps.log ?? ((line: string) => console.log(line));
	let lastLogged: { key: string; at: number } | null = null;
	const log = (
		decision: string,
		reason: string,
		detail: Record<string, unknown> = {},
		quiet = false,
	) => {
		const key = `${decision}:${reason}`;
		if (
			quiet &&
			lastLogged?.key === key &&
			now() - lastLogged.at < REPEAT_LOG_MS
		)
			return;
		lastLogged = { key, at: now() };
		write(
			JSON.stringify({
				event: "ec2.host_scaling",
				decision,
				reason,
				...detail,
			}),
		);
	};

	return async function pass(): Promise<HostScalingOutcome> {
		try {
			const { config } = deps;
			if (!config.enabled) return "skipped";
			const t = now();
			const [observed, group, state] = await Promise.all([
				deps.readRunning(),
				deps.ec2Configured ? deps.aws.describeGroup() : Promise.resolve(null),
				deps.state.read(),
			]);
			const running = observed
				? {
						at: observed.at.getTime(),
						platformRunning: observed.platformRunning,
					}
				: null;
			const ownerActive =
				deps.ec2Configured && group
					? await deps.ownerActive(config.ownerActiveMs)
					: false;
			const base = {
				now: t,
				config,
				ec2Configured: deps.ec2Configured,
				running,
				group,
				lastWakeAt: state.lastWakeAt,
				lastScaleDownAt: state.lastScaleDownAt,
				ownerActive,
			};
			const lowSince = nextLowSince({ ...base, lowSince: state.lowSince });
			if (lowSince !== state.lowSince) await deps.state.setLowSince(lowSince);
			const decision = decideHostScaling({ ...base, lowSince });
			const detail = {
				freestyleRunning: running?.platformRunning ?? null,
				desired: group?.desired ?? null,
			};

			if (decision.action === "skip" || decision.action === "hold") {
				log(decision.action, decision.reason, detail, true);
				return decision.action === "skip" ? "skipped" : "held";
			}
			if (decision.action === "wake") {
				if (!(await deps.state.claim("wake", config.minGapMs))) {
					log("skip", "rate-limited", detail, true);
					return "skipped";
				}
				await deps.aws.setDesired(1);
				log("wake", decision.reason, { ...detail, to: 1 });
				return "woke";
			}
			return await scaleDown(detail);
		} catch (error) {
			log("failed", "error", {
				error: String((error as Error)?.message ?? error),
			});
			return "failed";
		}
	};

	async function scaleDown(
		detail: Record<string, unknown>,
	): Promise<HostScalingOutcome> {
		const { config } = deps;
		const hold = (reason: string, extra: Record<string, unknown> = {}) => {
			log("hold", reason, { ...detail, ...extra }, true);
			return "held" as const;
		};
		if ((await deps.chats.runningTurns()) > 0) return hold("turn-running");

		const unsaved = await deps.chats.unsaved(CHECKPOINTS_PER_PASS + 1);
		if (unsaved.length > 0) {
			// Save them first; the next pass re-reads, so a chat written to meanwhile is saved again.
			const batch = unsaved.slice(0, CHECKPOINTS_PER_PASS);
			const outcomes: string[] = [];
			for (let i = 0; i < batch.length; i += CHECKPOINT_PARALLEL)
				outcomes.push(
					...(await Promise.all(
						batch
							.slice(i, i + CHECKPOINT_PARALLEL)
							.map((chat) => deps.checkpoint(chat)),
					)),
				);
			return hold("checkpointing", {
				saved: outcomes.filter((o) => o === "saved" || o === "unchanged")
					.length,
				failed: outcomes.filter((o) => o === "failed").length,
				noRepository: outcomes.filter((o) => o === "no-repository").length,
				moreThanThisPass: unsaved.length > batch.length,
			});
		}

		const hosts = await deps.hosts();
		if (hosts.unreachable > 0) return hold("host-unreachable", { ...hosts });
		if (hosts.resident > 0) return hold("workspaces-resident", { ...hosts });

		// The last look, right before the call: nothing started or was written since the checks.
		if ((await deps.chats.runningTurns()) > 0) return hold("turn-running");
		if ((await deps.chats.unsaved(1)).length > 0) return hold("checkpointing");

		if (!(await deps.state.claim("scale-down", config.minGapMs))) {
			log("skip", "rate-limited", detail, true);
			return "skipped";
		}
		await deps.aws.setDesired(0);
		log("scale-to-zero", "freestyle-quiet", { ...detail, to: 0 });
		return "scaled-to-zero";
	}
}
