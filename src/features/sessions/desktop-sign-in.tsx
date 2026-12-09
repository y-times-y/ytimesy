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
export function DesktopSignInRows() {
	const local = useLocalChats();
	const { busy, check } = useCheckAgain();
	// The card keeps its height while the app's state loads.
	if (!local) return <div className="min-h-[7.5rem]" aria-hidden="true" />;
	return (
		<ul className="flex flex-col gap-2" aria-label="This computer">
			{desktopSignInRows(local).map((row) => (
				<li
					key={row.id}
					className="flex items-center justify-between gap-3 rounded-lg bg-background/40 p-3 ring-1 ring-foreground/10"
				>
					<div className="min-w-0">
						<p className="font-medium">{row.label}</p>
						{row.hint ? (
							<p className="text-muted-foreground">{row.hint}</p>
						) : null}
					</div>
					<Button
						type="button"
						size="sm"
						variant="outline"
						disabled={row.does === "check" && busy}
						onClick={() =>
							row.does === "check"
								? check()
								: window.location.assign("/?settings=computer")
						}
					>
						{row.action}
					</Button>
				</li>
			))}
		</ul>
	);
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
