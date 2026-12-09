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
	/**
	 * Wake one host when this many new chats were created within burstWindowMinutes (15 in 3 minutes, 5 a minute): a burst
	 * fills Freestyle with paused machines, so its running count stays low while the 100 machine and 55 percent disk lines
	 * come up fast, and a host takes about 4 minutes to boot (2026-12-06, stage Y: woken 4 minutes in, ready 4 later).
	 * A rate, not a machine count, because saved machines sit near 100 on an ordinary day and would keep a host on.
	 */
	wakeAtNewChats: 15,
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
	/** A new host takes about this long from SetDesiredCapacity to taking workspaces (launch, boot, enroll, first heartbeat). */
	bootMinutes: 4,
	/** Recent EC2 placements are counted over this window to get a per-minute rate. */
	burstWindowMinutes: 3,
	/** Free slots kept after the burst's demand during the boot (the host scaler's own floor). */
	burstMinFreeSlots: 16,
	/**
	 * Slots a host has when no host answered with its capacity (WORKSPACE_OVERFLOW.ec2SlotsPerHost): a metal host's
	 * ~390, so a burst one host carries does not order a second ($5 an hour each).
	 */
	burstFallbackSlotsPerHost: 390,
	/** A burst order is repeated at most this often; hosts already starting count as capacity. */
	burstGapMinutes: 1,
	/** Each host a burst orders must be affordable for this many hours of the day's remaining budget. */
	burstBudgetHours: 1,
	group: "ytimesy-workspace-host",
	region: "us-east-1",
} as const;

export type HostScalingEnv = {
	readonly YTIMESY_EC2_HOST_SCALING?: string;
	readonly YTIMESY_EC2_WAKE_AT?: string;
	readonly YTIMESY_EC2_WAKE_AT_NEW_CHATS?: string;
	readonly YTIMESY_EC2_LOW_BELOW?: string;
	readonly YTIMESY_EC2_SCALE_DOWN_GRACE_MINUTES?: string;
	readonly YTIMESY_EC2_SCALE_MIN_GAP_MINUTES?: string;
	readonly YTIMESY_EC2_BOOT_MINUTES?: string;
	readonly YTIMESY_EC2_BURST_WINDOW_MINUTES?: string;
	readonly YTIMESY_EC2_HOST_GROUP?: string;
	readonly YTIMESY_EC2_FIRST?: string;
	readonly AWS_REGION?: string;
};

export type HostScalingConfig = {
	/** Off unless YTIMESY_EC2_HOST_SCALING is "on": everything below is then never reached. */
	readonly enabled: boolean;
	readonly wakeAt: number;
	readonly wakeAtNewChats: number;
	readonly lowBelow: number;
	readonly graceMs: number;
	readonly minGapMs: number;
	readonly observationFreshMs: number;
	readonly ownerActiveMs: number;
	/** YTIMESY_EC2_FIRST: EC2 is where every allowed user starts, so a host is wanted whenever the feature is on. */
	readonly ec2First: boolean;
	readonly bootMinutes: number;
	readonly burstWindowMinutes: number;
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
		wakeAtNewChats: Math.floor(
			positive(env.YTIMESY_EC2_WAKE_AT_NEW_CHATS, HOST_SCALING.wakeAtNewChats),
		),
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
		bootMinutes: positive(
			env.YTIMESY_EC2_BOOT_MINUTES,
			HOST_SCALING.bootMinutes,
		),
		burstWindowMinutes: positive(
			env.YTIMESY_EC2_BURST_WINDOW_MINUTES,
			HOST_SCALING.burstWindowMinutes,
		),
		group: env.YTIMESY_EC2_HOST_GROUP?.trim() || HOST_SCALING.group,
		region: env.AWS_REGION?.trim() || HOST_SCALING.region,
	};
}

export type ScalingInput = {
	readonly now: number;
	readonly config: HostScalingConfig;
	/** EC2 workspaces are switched on and hosts are configured (placement can use a host at all). */
	readonly ec2Configured: boolean;
	/** New root chats created within config.burstWindowMinutes; null when not read (only read with the group at 0). */
	readonly newChatsInWindow?: number | null;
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
	/**
	 * Freestyle's disk is full by a fresh fleet observation: it refuses every new machine, so new chats can only go to
	 * EC2, and a chat queues until a host is up (2026-12-08: a day of queued chats with both groups at 0).
	 */
	readonly storageFull?: boolean;
};

export type ScalingDecision =
	| {
			readonly action: "wake";
			readonly reason:
				| "freestyle-count"
				| "new-chat-rate"
				| "owner-trial"
				| "freestyle-storage-full";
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
			: input.storageFull
				? "freestyle-storage-full"
				: count !== null && count >= config.wakeAt
					? "freestyle-count"
					: input.newChatsInWindow != null &&
							input.newChatsInWindow >= config.wakeAtNewChats
						? "new-chat-rate"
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
	// Retiring the host would queue every new chat again until storage frees up.
	if (input.storageFull)
		return { action: "hold", reason: "freestyle-storage-full" };
	if (count === null) return { action: "hold", reason: "count-stale" };
	if (count >= config.lowBelow)
		return { action: "hold", reason: "freestyle-above-low" };
	if (input.lowSince === null || now - input.lowSince < config.graceMs)
		return { action: "hold", reason: "low-grace" };
	if (lastAction && gap < config.minGapMs)
		return { action: "skip", reason: "rate-limited" };
	return { action: "scale-down-check", reason: "freestyle-quiet" };
}

/**
 * Whether an enrolled host that answered its health check has a free slot, whichever group (Docker or Firecracker)
 * it belongs to. A group at 0 is then not "no host": waking it would start a second, empty host beside a serving one
 * (2026-12-06: a test account chat woke an empty Docker host while a Firecracker host had 74 free slots).
 */
export function hostUpElsewhere(
	fleet:
		| {
				readonly hosts: number;
				readonly capacity?: number;
				readonly freeSlots: number;
		  }
		| null
		| undefined,
): boolean {
	return Boolean(fleet && fleet.hosts > 0 && fleet.freeSlots > 0);
}

export type BurstInput = {
	readonly now: number;
	readonly config: HostScalingConfig;
	readonly running: ScalingInput["running"];
	/** The group with its maximum; null when AWS did not answer. */
	readonly group: {
		readonly desired: number;
		readonly inService: number;
		readonly max: number;
	} | null;
	/** Totals of the hosts that answered their health check; null when none could be read. */
	readonly fleet: {
		readonly freeSlots: number;
		readonly capacity: number;
		readonly hosts: number;
	} | null;
	/** EC2 chats created within config.burstWindowMinutes; null when the count could not be read. */
	readonly placementsInWindow: number | null;
	/** Today's EC2 spend (placement's estimate); infinite when unknown. */
	readonly spentTodayUsd: number;
	readonly dailyBudgetUsd: number;
	readonly hostHourlyUsd: number;
	/** The last wake, burst order or scale-down, epoch ms. */
	readonly lastActionAt: number | null;
};

export type BurstDecision =
	| {
			readonly action: "scale-out";
			readonly reason: "placement-burst";
			/** The new desired capacity and how many hosts that adds. */
			readonly to: number;
			readonly add: number;
			readonly perMinute: number;
			readonly needed: number;
			readonly available: number;
	  }
	| {
			readonly action: "hold" | "skip";
			readonly reason: string;
			readonly [detail: string]: unknown;
	  };

/**
 * Whether demand-based scale-out is on and a host is up (a group at 0 is the wake rule's). Freestyle's running
 * count is not asked: a burst fills Freestyle with paused machines, not running ones, so gating on the running
 * mark meant a burst that overflowed 62 chats to EC2 in 5 minutes never ordered a host (2026-12-05). The demand
 * itself (placements, free slots, budget) is decideBurstScaleOut's.
 */
export function burstWanted(
	input: Pick<BurstInput, "config" | "group"> &
		Partial<Pick<BurstInput, "now" | "running">>,
): boolean {
	const { config, group } = input;
	return Boolean(config.enabled && group && group.desired >= 1);
}

/**
 * Demand-based scale-out. Free slots only fall low after the burst has
 * landed, and a host takes bootMinutes to arrive, so this looks at the rate
 * of new EC2 placements instead: the slots the next boot period will use
 * (rate x bootMinutes, plus the floor the host scaler keeps free) against the
 * free slots now plus the slots of hosts already starting. Any shortfall
 * orders every host it needs in one call, bounded by the group maximum and by
 * what the day's remaining EC2 budget pays for (burstBudgetHours of each).
 */
export function decideBurstScaleOut(input: BurstInput): BurstDecision {
	const { config, group, fleet } = input;
	if (!burstWanted(input) || !group)
		return { action: "hold", reason: "burst-not-wanted" };
	if (!fleet || input.placementsInWindow === null)
		return { action: "hold", reason: "burst-demand-unknown" };
	// No chat was placed on EC2 in the window: a burst is made of placements, so there is none to cover. The
	// free-slot floor alone must never order a host (2026-12-05: it ordered one a minute while nothing ran).
	if (input.placementsInWindow === 0)
		return { action: "hold", reason: "burst-no-demand" };
	const slotsPerHost =
		fleet.hosts > 0 && fleet.capacity > 0
			? Math.max(1, Math.round(fleet.capacity / fleet.hosts))
			: HOST_SCALING.burstFallbackSlotsPerHost;
	const perMinute = input.placementsInWindow / config.burstWindowMinutes;
	const needed =
		Math.ceil(perMinute * config.bootMinutes) + HOST_SCALING.burstMinFreeSlots;
	const starting = Math.max(0, group.desired - group.inService);
	const available = fleet.freeSlots + starting * slotsPerHost;
	const detail = { perMinute, needed, available, slotsPerHost };
	if (needed <= available)
		return { action: "hold", reason: "burst-covered", ...detail };
	const wanted = Math.ceil((needed - available) / slotsPerHost);
	const room = Math.max(0, group.max - group.desired);
	if (room === 0) return { action: "hold", reason: "burst-at-max", ...detail };
	const remainingUsd = input.dailyBudgetUsd - input.spentTodayUsd;
	const affordable =
		Number.isFinite(remainingUsd) && remainingUsd > 0
			? Math.floor(
					remainingUsd / (input.hostHourlyUsd * HOST_SCALING.burstBudgetHours),
				)
			: 0;
	if (affordable < 1)
		return { action: "hold", reason: "burst-over-budget", ...detail };
	if (
		input.lastActionAt &&
		input.now - input.lastActionAt < HOST_SCALING.burstGapMinutes * 60_000
	)
		return { action: "skip", reason: "rate-limited", ...detail };
	const add = Math.min(wanted, room, affordable);
	return {
		action: "scale-out",
		reason: "placement-burst",
		to: group.desired + add,
		add,
		perMinute,
		needed,
		available,
	};
}
