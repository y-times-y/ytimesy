import { WORKSPACE_OVERFLOW } from "./workspace-placement";

/**
 * EC2 workspace hosts on demand (docs/workspace-host-autoscaling.md). The
 * group `ytimesy-workspace-host` stays at 0 until Freestyle nears its soft
 * cap; the origin wakes one host early enough to be enrolled by the time the
 * count reaches the cap (a host boots and enrolls in about 1.5 minutes), and
 * sets the group back to 0 once Freestyle has stayed quiet and every chat on
 * the host is saved to its work-in-progress ref. Pure decisions only; the
 * reads and the AWS calls are in services/workspace-host-scaling.ts.
 */
export const HOST_SCALING = {
	/** Wake one host when Freestyle's running count reaches this (the soft cap is 36). */
	wakeAt: 28,
	/** Scale to zero only after the count stayed below this... */
	lowBelow: 20,
	/** ...for this long. */
	graceMinutes: 30,
	/** At most one SetDesiredCapacity from this feature in this window (wake and scale-down share it). */
	minGapMinutes: 5,
	/** The running count is trusted for this long after its reading. */
	observationFreshMinutes: 15,
	/** An owner-trial user counts as active this long after the chat's last write. */
	ownerActiveMinutes: 30,
	group: "ytimesy-workspace-host",
	region: "us-east-1",
} as const;

export type HostScalingEnv = {
	readonly YTIMESY_EC2_HOST_SCALING?: string;
	readonly YTIMESY_EC2_WAKE_AT?: string;
	readonly YTIMESY_EC2_LOW_BELOW?: string;
	readonly YTIMESY_EC2_SCALE_DOWN_GRACE_MINUTES?: string;
	readonly YTIMESY_EC2_SCALE_MIN_GAP_MINUTES?: string;
	readonly YTIMESY_EC2_HOST_GROUP?: string;
	readonly YTIMESY_EC2_FIRST?: string;
	readonly AWS_REGION?: string;
};

export type HostScalingConfig = {
	/** Off unless YTIMESY_EC2_HOST_SCALING is "on": everything below is then never reached. */
	readonly enabled: boolean;
	readonly wakeAt: number;
	readonly lowBelow: number;
	readonly graceMs: number;
	readonly minGapMs: number;
	readonly observationFreshMs: number;
	readonly ownerActiveMs: number;
	/** YTIMESY_EC2_FIRST: EC2 is where every allowed user starts, so a host is wanted whenever the feature is on. */
	readonly ec2First: boolean;
	readonly group: string;
	readonly region: string;
};

function positive(value: string | undefined, fallback: number) {
	const parsed = Number(value);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * The settings from the environment. Opt in with YTIMESY_EC2_HOST_SCALING=on;
 * unset, "off" or anything else keeps today's behavior (the host stays as the
 * group has it). The wake mark is held below the soft cap and the low mark
 * below the wake mark, so a bad value cannot make the two rules fight.
 */
export function hostScalingConfig(
	env: HostScalingEnv = process.env,
): HostScalingConfig {
	const ceiling = WORKSPACE_OVERFLOW.freestyleSoftCap - 1;
	const wakeAt = Math.min(
		ceiling,
		Math.floor(positive(env.YTIMESY_EC2_WAKE_AT, HOST_SCALING.wakeAt)),
	);
	const lowBelow = Math.min(
		wakeAt - 1,
		Math.floor(positive(env.YTIMESY_EC2_LOW_BELOW, HOST_SCALING.lowBelow)),
	);
	return {
		enabled: (env.YTIMESY_EC2_HOST_SCALING ?? "").trim().toLowerCase() === "on",
		wakeAt,
		lowBelow,
		graceMs:
			positive(
				env.YTIMESY_EC2_SCALE_DOWN_GRACE_MINUTES,
				HOST_SCALING.graceMinutes,
			) * 60_000,
		minGapMs:
			positive(
				env.YTIMESY_EC2_SCALE_MIN_GAP_MINUTES,
				HOST_SCALING.minGapMinutes,
			) * 60_000,
		observationFreshMs: HOST_SCALING.observationFreshMinutes * 60_000,
		ownerActiveMs: HOST_SCALING.ownerActiveMinutes * 60_000,
		ec2First: /^(1|true)$/i.test(env.YTIMESY_EC2_FIRST?.trim() ?? ""),
		group: env.YTIMESY_EC2_HOST_GROUP?.trim() || HOST_SCALING.group,
		region: env.AWS_REGION?.trim() || HOST_SCALING.region,
	};
}

export type ScalingInput = {
	readonly now: number;
	readonly config: HostScalingConfig;
	/** EC2 workspaces are switched on and hosts are configured (placement can use a host at all). */
	readonly ec2Configured: boolean;
	/** The last Freestyle running count (epoch ms of the reading), or null. */
	readonly running: {
		readonly at: number;
		readonly platformRunning: number;
	} | null;
	/** The group's desired capacity and instances in service; null when AWS did not answer. */
	readonly group: {
		readonly desired: number;
		readonly inService: number;
	} | null;
	readonly lowSince: number | null;
	readonly lastWakeAt: number | null;
	readonly lastScaleDownAt: number | null;
	/** An owner-trial user has a chat running or written to lately. */
	readonly ownerActive: boolean;
};

export type ScalingDecision =
	| {
			readonly action: "wake";
			readonly reason: "freestyle-count" | "owner-trial";
	  }
	| { readonly action: "scale-down-check"; readonly reason: "freestyle-quiet" }
	| { readonly action: "hold" | "skip"; readonly reason: string };

function freshCount(input: ScalingInput) {
	const { running, now, config } = input;
	return running && now - running.at <= config.observationFreshMs
		? running.platformRunning
		: null;
}

/**
 * When the count first stayed below the low mark, carried forward: kept while
 * the count stays below, restarted when it rises to the mark or is unknown.
 */
export function nextLowSince(input: ScalingInput): number | null {
	const count = freshCount(input);
	if (count === null || count >= input.config.lowBelow) return null;
	return input.lowSince ?? input.now;
}

export function decideHostScaling(input: ScalingInput): ScalingDecision {
	const { config, now, group } = input;
	if (!config.enabled) return { action: "skip", reason: "disabled" };
	if (!input.ec2Configured) return { action: "skip", reason: "ec2-off" };
	if (!group) return { action: "skip", reason: "group-unreadable" };
	const count = freshCount(input);
	const wantsHost = input.ownerActive || config.ec2First;
	const lastAction = Math.max(
		input.lastWakeAt ?? 0,
		input.lastScaleDownAt ?? 0,
	);
	const gap = now - lastAction;

	if (group.desired === 0) {
		// Only ever 0 to 1: a host that is up scales itself out (infra/workspace-host/scaler.mjs).
		const reason = wantsHost
			? "owner-trial"
			: count !== null && count >= config.wakeAt
				? "freestyle-count"
				: null;
		if (!reason)
			return {
				action: "hold",
				reason: count === null ? "count-stale" : "below-wake-mark",
			};
		if (lastAction && gap < config.minGapMs)
			return { action: "skip", reason: "rate-limited" };
		return { action: "wake", reason };
	}

	if (wantsHost)
		return {
			action: "hold",
			reason: input.ownerActive ? "owner-trial-active" : "ec2-first",
		};
	if (count === null) return { action: "hold", reason: "count-stale" };
	if (count >= config.lowBelow)
		return { action: "hold", reason: "freestyle-above-low" };
	if (input.lowSince === null || now - input.lowSince < config.graceMs)
		return { action: "hold", reason: "low-grace" };
	if (lastAction && gap < config.minGapMs)
		return { action: "skip", reason: "rate-limited" };
	return { action: "scale-down-check", reason: "freestyle-quiet" };
}
