import { ChevronRight, KeyRound } from "lucide-react";
import { useState } from "react";
import { Button } from "#/components/ui/button";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	CLAUDE_SIGN_IN_HINT,
	CLAUDE_SIGN_IN_LABEL,
	claudeCodeSignedOut,
	desktopSignInRows,
} from "#/domain/desktop-sign-in-rows";
import { useLocalChats } from "../local-devices/use-local-chats";
import { ClaudeMark } from "./claude-mark";
import { CodexMark } from "./codex-mark";
import { ModelProviderLogo } from "./model-provider-logo";

/** Asks the app to read Claude Code's sign-in again; the new state arrives by the app's own broadcast. */
function useCheckAgain() {
	const [busy, setBusy] = useState(false);
	const check = () => {
		const local = desktopBridge()?.local;
		if (!local?.checkClaudeCode || busy) return;
		setBusy(true);
		local
			.checkClaudeCode()
			.catch(() => undefined)
			.finally(() => setBusy(false));
	};
	return { busy, check };
}

/**
 * The steps this computer offers when no model works yet, one row each
 * (desktop only; renders nothing until the app's state has arrived).
 */
export function DesktopSignInRows({
	onChooseModel,
}: {
	/** Opens the model picker: shown when the computer has models and none is chosen. */
	onChooseModel?: () => void;
}) {
	const local = useLocalChats();
	const { busy, check } = useCheckAgain();
	// The card keeps its height while the app's state loads.
	if (!local) return <div className="min-h-[7.5rem]" aria-hidden="true" />;
	const rows = desktopSignInRows(local);
	// Models are here already: nothing to set up, only to choose.
	if (rows.length === 0)
		return onChooseModel ? (
			<button
				type="button"
				className="group flex w-full items-center gap-3.5 rounded-xl bg-background/40 p-3 text-left ring-1 ring-foreground/10 transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-foreground"
				onClick={onChooseModel}
			>
				<span className="min-w-0 flex-1">
					<span className="block font-medium">Choose a model</span>
					<span className="block text-muted-foreground">
						Your models on this computer are ready.
					</span>
				</span>
				<span className="flex shrink-0 items-center gap-1.5 text-muted-foreground group-hover:text-foreground">
					Choose
					<ChevronRight size={16} aria-hidden="true" />
				</span>
			</button>
		) : null;
	return (
		<ul className="flex flex-col gap-2" aria-label="This computer">
			{rows.map((row) => (
				<li key={row.id}>
					<button
						type="button"
						className="group flex w-full items-center gap-3.5 rounded-xl bg-background/40 p-3 text-left ring-1 ring-foreground/10 transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-foreground disabled:opacity-60"
						disabled={row.does === "check" && busy}
						onClick={() =>
							row.does === "check"
								? check()
								: window.location.assign("/?settings=computer")
						}
					>
						<span className="grid size-10 shrink-0 place-items-center rounded-lg bg-foreground/5">
							<RowLogo id={row.id} />
						</span>
						<span className="min-w-0 flex-1">
							<span className="block font-medium">{row.label}</span>
							{row.hint ? (
								<span className="block text-muted-foreground">{row.hint}</span>
							) : null}
							{row.id === "key" ? (
								<span className="mt-2 flex gap-1.5" aria-hidden="true">
									{KEY_PROVIDERS.map((provider) => (
										<span
											key={provider}
											className="grid size-[26px] place-items-center rounded-md bg-foreground/5"
										>
											<ModelProviderLogo provider={provider} size={14} />
										</span>
									))}
								</span>
							) : null}
						</span>
						<span className="flex shrink-0 items-center gap-1.5 text-muted-foreground group-hover:text-foreground">
							{row.action}
							<ChevronRight size={16} aria-hidden="true" />
						</span>
					</button>
				</li>
			))}
		</ul>
	);
}

/** The provider marks a key can be for. */
const KEY_PROVIDERS = [
	"openai",
	"anthropic",
	"google",
	"x-ai",
	"openrouter",
] as const;

/** One row's mark: the maker's own, or a key. */
function RowLogo({ id }: { id: "claude-code" | "chatgpt" | "key" }) {
	if (id === "claude-code") return <ClaudeMark size={22} />;
	if (id === "chatgpt") return <CodexMark size={22} />;
	return <KeyRound size={20} aria-hidden="true" />;
}

/** The picker's single line when Claude Code is installed but signed out. */
export function ClaudeSignInLine() {
	const local = useLocalChats();
	const { busy, check } = useCheckAgain();
	if (!claudeCodeSignedOut(local)) return null;
	return (
		<div
			className="model-picker-status flex items-center justify-between gap-2"
			data-kind="claude-sign-in"
			title={CLAUDE_SIGN_IN_HINT}
		>
			<span>{CLAUDE_SIGN_IN_LABEL}</span>
			<Button
				type="button"
				size="sm"
				variant="ghost"
				disabled={busy}
				onClick={check}
			>
				Check again
			</Button>
		</div>
	);
}

/** Next to the chat's "Claude Code is not signed in." line. */
export function ClaudeSignedOutActions() {
	const { busy, check } = useCheckAgain();
	return (
		<span className="ml-2 inline-flex items-center gap-2 text-muted-foreground">
			<Button
				type="button"
				size="sm"
				variant="ghost"
				disabled={busy}
				onClick={check}
			>
				Check again
			</Button>
			<span>Or pick another model.</span>
		</span>
	);
}
