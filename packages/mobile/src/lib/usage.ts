import {
	type ClaudePlanUsage,
	claudePlanUsageBars,
} from "#/domain/claude-plan-usage";
import type { CodexUsage } from "#/domain/codex-usage";
import {
	type GrokPlanUsage,
	grokPlanUsageBars,
} from "#/domain/grok-plan-usage";
import { type PlanUsageBar, planUsageBars } from "#/domain/plan-usage-bars";
import type { SubscriptionProvider } from "#/domain/subscription-accounts";
import { call } from "./api";

export type { PlanUsageBar };

/** How much of a plan is used, window by window; empty when it does not say. */
export async function planUsage(
	provider: SubscriptionProvider,
): Promise<readonly PlanUsageBar[]> {
	const now = Date.now();
	if (provider === "codex")
		return planUsageBars(await call<CodexUsage | null>("chatgptUsage", {}));
	return provider === "claude"
		? claudePlanUsageBars(
				await call<ClaudePlanUsage | null>("claudeUsage", {}),
				now,
			)
		: grokPlanUsageBars(await call<GrokPlanUsage | null>("grokUsage", {}), now);
}
