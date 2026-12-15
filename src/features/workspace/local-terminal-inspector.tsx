import { useHydrated } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";
import { desktopErrorMessage } from "#/domain/desktop-errors";
import {
	LOCAL_TERMINAL_MESSAGES,
	localTerminalState,
} from "#/domain/local-terminal";
import {
	cancelInteraction,
	finishInteraction,
} from "#/features/analytics/web-vitals";
import { showLinkFailure } from "#/features/app/link-failure-toast";
import type { LocalChatFiles } from "./local-chat-files";
import { RetryButton } from "./retry-button";
import { keepFitted, openTerminalLink } from "./terminal-fit";
import { TerminalPlaceholder } from "./terminal-inspector";
import { terminalLinksAt } from "./terminal-links";
import { TERMINAL_OPTIONS, terminalTheme } from "./terminal-options";

/**
 * The Terminal tab of a chat that runs on this computer: a real shell in the
 * chat's worktree, reached only through the desktop bridge (the app's main
 * process runs it). Same box, colors and notices as the web's terminal; the
 * shell's output stays on this computer. xterm loads when the tab opens.
 */
export default function ComputerTerminal({
	local,
	pending,
}: {
	local?: LocalChatFiles;
	/** Where the chat runs, or which computer this is, is still being read. */
	pending: boolean;
}) {
	const hydrated = useHydrated();
	const state = localTerminalState({
		hydrated,
		placementPending: pending,
		hasLocal: Boolean(local),
		hasTerminalBridge: hydrated && Boolean(desktopBridge()?.terminal),
	});
	if (state === "waiting") return <TerminalPlaceholder />;
	if (state === "ready" && local)
		return (
			<LocalTerminalInspector
				key={`${local.folder}:${local.sessionId}`}
				local={local}
			/>
		);
	return (
		<section className="inspector-empty" aria-live="polite">
			<p>
				{LOCAL_TERMINAL_MESSAGES[state === "update" ? "update" : "elsewhere"]}
			</p>
		</section>
	);
}

function LocalTerminalInspector({ local }: { local: LocalChatFiles }) {
	const [container, setContainer] = useState<HTMLDivElement | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [connected, setConnected] = useState(false);
	const [retryGeneration, setRetryGeneration] = useState(0);
	const { folder, sessionId } = local;

	// biome-ignore lint/correctness/useExhaustiveDependencies: retryGeneration re-attaches (Restart terminal).
	useEffect(() => {
		const bridge = desktopBridge()?.terminal;
		if (!container || !bridge) return;
		let closed = false;
		let dispose: (() => void) | undefined;
		void (async () => {
			const [{ Terminal }, { FitAddon }] = await Promise.all([
				import("@xterm/xterm"),
				import("@xterm/addon-fit"),
			]);
			await import("@xterm/xterm/css/xterm.css");
			if (closed) return;
			const term = new Terminal({
				...TERMINAL_OPTIONS,
				theme: terminalTheme(),
			});
			const fit = new FitAddon();
			term.loadAddon(fit);
			term.open(container);
			term.registerLinkProvider({
				provideLinks: (row, done) => {
					const links = terminalLinksAt(term.buffer.active, row, term.cols);
					done(
						links.length
							? links.map((link) => ({
									range: { start: link.start, end: link.end },
									text: link.url,
									decorations: { underline: true, pointerCursor: true },
									activate: (_event: MouseEvent, text: string) =>
										void openTerminalLink(text, (url) =>
											showLinkFailure(
												{ url, reason: "failed" },
												async (u) =>
													window.ytimesyDesktop?.openLink?.(u) ?? false,
											),
										),
								}))
							: undefined,
					);
				},
			});
			if (closed) {
				term.dispose();
				return;
			}
			fit.fit();
			setError(null);
			// Output that arrives before the shell's earlier output is written waits.
			let ready = false;
			const waiting: string[] = [];
			const off = bridge.onEvent((event) => {
				if (event.chatId !== sessionId) return;
				if (event.kind === "data") {
					if (ready) term.write(event.data);
					else waiting.push(event.data);
					return;
				}
				setConnected(false);
				setError("The shell ended.");
			});
			const dataSub = term.onData((data) => bridge.write(sessionId, data));
			const stopFitting = keepFitted(
				container,
				() => fit.fit(),
				() => bridge.resize(sessionId, term.cols, term.rows),
			);
			dispose = () => {
				stopFitting();
				dataSub.dispose();
				off();
				// The shell keeps running (another chat and back): only Close ends it.
				term.dispose();
			};
			try {
				const { replay } = await bridge.open({
					folder,
					sessionId,
					cols: term.cols,
					rows: term.rows,
				});
				if (closed) return;
				if (replay) term.write(replay, () => term.scrollToBottom());
				for (const data of waiting) term.write(data);
				ready = true;
				setConnected(true);
				finishInteraction("terminal_ready");
				term.focus();
			} catch (failure) {
				if (closed) return;
				setError(desktopErrorMessage(failure, "The terminal failed to start."));
				setConnected(false);
			}
			if (closed) dispose();
		})().catch(() => {
			if (closed) return;
			setError("The terminal failed to load.");
			setConnected(false);
		});
		return () => {
			closed = true;
			cancelInteraction("terminal_ready");
			dispose?.();
			setConnected(false);
		};
	}, [container, folder, sessionId, retryGeneration]);

	// A restart after the shell ended: the app starts a fresh one on open.
	const restart = () => {
		setError(null);
		setRetryGeneration((generation) => generation + 1);
	};

	return (
		<section className="terminal-inspector" aria-label="Terminal">
			{error ? (
				<div className="terminal-inspector-notice">
					<p className="terminal-inspector-error" role="alert">
						{error}
					</p>
					<RetryButton label="Restart terminal" onClick={restart} />
				</div>
			) : connected ? null : (
				<div className="terminal-inspector-notice">
					<p className="desktop-inspector-status">Starting terminal…</p>
				</div>
			)}
			<div
				ref={setContainer}
				className="terminal-inspector-frame"
				data-connected={connected ? "true" : "false"}
			/>
		</section>
	);
}
