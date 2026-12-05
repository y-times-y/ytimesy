import { isCanaryChat } from "../adapters/canary-chat";

/**
 * Whether this turn is the synthetic canary's and runs text only: no machine
 * is started or woken for it, and it has no tools (docs/interruption-monitoring.md,
 * "Zero-cost setup"). Opt-in with YTIMESY_CANARY_TEXT_ONLY=on; only the chat
 * marked `chat_role = 'canary'` is affected, never a person's chat. A failed
 * read answers false: the turn then runs as before.
 */
export async function canaryTextOnlyTurn(
	owner: { readonly id: string; readonly userId: string },
	env: Readonly<Record<string, string | undefined>>,
	isCanary: (
		userId: string,
		sessionId: string,
	) => Promise<boolean> = isCanaryChat,
): Promise<boolean> {
	if (env.YTIMESY_CANARY_TEXT_ONLY?.trim().toLowerCase() !== "on") return false;
	return isCanary(owner.userId, owner.id).catch(() => false);
}
