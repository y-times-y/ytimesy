import type { ModelStep, ProtocolModel } from "./bounded-explorer";

/**
 * Two turn starts of one user whose usage window is exhausted and who holds
 * one unspent referral reward (assertUsageWindowsOpen and
 * redeemReferralResetIfBlocked in src/server/adapters/infrastructure-usage.ts).
 * Each reads the windows outside the lock, sees the window exhausted, then,
 * under the usage lock (pg_advisory_xact_lock 81738420), reads them again.
 * If they are still exhausted and a reward is left, it spends the reward and
 * resets the window. Otherwise it returns false, and the caller refuses the
 * turn ("usage window exhausted").
 */
type Pc = "start" | "sawExhausted" | "admitted" | "refused";
export type ReferralState = {
	exhausted: boolean;
	rewards: number;
	lockHeldBy: number | null;
	starts: Pc[];
	spent: number;
};

export function referralResetModel(): ProtocolModel<ReferralState> {
	return {
		initial: {
			exhausted: true,
			rewards: 1,
			lockHeldBy: null,
			starts: ["start", "start"],
			spent: 0,
		},
		steps: (state) => state.starts.flatMap((_, i) => startSteps(state, i)),
		violations: (state) => [
			...(state.spent > 1 ? ["!two-rewards-for-one-reset"] : []),
			...(state.starts.some((pc) => pc === "refused") && !state.exhausted
				? ["!refused-while-window-open"]
				: []),
		],
	};
}

const clone = (s: ReferralState): ReferralState =>
	JSON.parse(JSON.stringify(s));

function startSteps(
	state: ReferralState,
	i: number,
): ModelStep<ReferralState>[] {
	const pc = state.starts[i];
	const next = clone(state);
	const name = `turn start ${i + 1}`;
	if (pc === "start") {
		if (!state.exhausted) {
			next.starts[i] = "admitted";
			return [{ label: `${name} reads the window open and is admitted`, next }];
		}
		next.starts[i] = "sawExhausted";
		return [{ label: `${name} reads the window exhausted`, next }];
	}
	if (pc === "sawExhausted" && state.lockHeldBy === null) {
		// The locked part is one transaction: re-read, redeem, reset, commit.
		if (state.exhausted && state.rewards > 0) {
			next.rewards -= 1;
			next.spent += 1;
			next.exhausted = false;
			next.starts[i] = "admitted";
			return [
				{
					label: `${name} spends the reward and resets the window (under the lock)`,
					next,
				},
			];
		}
		next.starts[i] = "refused";
		return [
			{
				label: `${name} re-reads under the lock, finds nothing to redeem and is refused`,
				next,
			},
		];
	}
	return [];
}
