import type { LocalChatsState } from "./desktop-bridge";

/** One step a person on this computer can take to get a working model. */
export type DesktopSignInRow = {
	readonly id: "claude-code" | "chatgpt" | "key";
	readonly label: string;
	/** Shown under the label only when there is a how-to. */
	readonly hint?: string;
	readonly action: string;
	/** "check" re-reads Claude Code's sign-in; "settings" opens Settings > This computer. */
	readonly does: "check" | "settings";
};

/** The Claude Code row's hint and the picker's single line. */
export const CLAUDE_SIGN_IN_LABEL = "Claude Code: sign in";
export const CLAUDE_SIGN_IN_HINT =
	"Run claude in Terminal and sign in, then Check again.";

/** This computer has a working login or key (Claude Code signed in, ChatGPT, Grok, or a key): it has models to choose from. */
export function computerHasModels(state: LocalChatsState | null) {
	return ((state?.providers as readonly string[] | undefined)?.length ?? 0) > 0;
}

/** Claude Code is installed here but signed out. */
export function claudeCodeSignedOut(state: LocalChatsState | null) {
	return Boolean(state?.claudeCode) && state?.claudeCodeAuth === "signed-out";
}

/**
 * What the "Choose a model to send" card offers on a computer, from the
 * app's own state: sign in to Claude Code (installed, signed out) or
 * install it, sign in with ChatGPT, or add a key. A route already working
 * is left out.
 */
export function desktopSignInRows(
	state: LocalChatsState | null,
): readonly DesktopSignInRow[] {
	const has = (id: string) =>
		(state?.providers as readonly string[] | undefined)?.includes(id);
	const rows: DesktopSignInRow[] = [];
	if (claudeCodeSignedOut(state))
		rows.push({
			id: "claude-code",
			label: CLAUDE_SIGN_IN_LABEL,
			hint: CLAUDE_SIGN_IN_HINT,
			action: "Check again",
			does: "check",
		});
	else if (state && !state.claudeCode)
		rows.push({
			id: "claude-code",
			label: "Claude Code",
			hint: "Use your Claude plan. Install it, then sign in.",
			action: "Install",
			does: "settings",
		});
	if (!has("codex"))
		rows.push({
			id: "chatgpt",
			label: "ChatGPT plan",
			hint: "Use your Codex plan. Sign in with ChatGPT.",
			action: "Sign in",
			does: "settings",
		});
	// A key is offered only when nothing else works here: a computer with a
	// working login or key has its models, and the person just has to pick one.
	if (!computerHasModels(state))
		rows.push({
			id: "key",
			label: "API key",
			hint: "OpenAI, Anthropic, Google, xAI or OpenRouter.",
			action: "Add a key",
			does: "settings",
		});
	return rows;
}
