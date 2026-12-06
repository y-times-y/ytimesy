import { useEffect, useState } from "react";
import {
	type AppUpdateView,
	type UpdatePrompt,
	type UpdatePromptAction,
	updatePrompt,
} from "#/domain/desktop-update";

/**
 * The desktop app's one update prompt, bottom right, once an update has been
 * downloaded: "Update ready: ytimesy 0.2.0" with Install now and Remind me
 * later. The app shell is updated only through its updater (the page always
 * comes from the server), so a page newer than the app is never reported as a problem.
 * The web's "A new version is available. Reload" (reconnecting-notice.tsx)
 * never shows in the desktop. Lazy: only the desktop app loads it, after
 * hydration; nothing of it is in the server HTML.
 */
export default function DesktopUpdateNotice() {
	const [update, setUpdate] = useState<AppUpdateView | null>(null);
	// Install now pressed while a local chat runs: the question about waiting.
	const [asking, setAsking] = useState(false);
	useEffect(() => {
		const bridge = window.ytimesyDesktop?.updates;
		if (!bridge) return;
		let live = true;
		void bridge.state().then((state) => {
			if (live) setUpdate(state);
		});
		const off = bridge.onState((state) => {
			setUpdate(state);
			if (state.kind !== "ready" || !state.chatRunning) setAsking(false);
		});
		return () => {
			live = false;
			off();
		};
	}, []);
	const prompt = updatePrompt({ update, asking });
	if (!prompt) return null;
	const bridge = window.ytimesyDesktop?.updates;
	const run = (action: UpdatePromptAction) => {
		switch (action) {
			case "install":
				// A running local chat is never cut off: ask first.
				if (update?.kind === "ready" && update.chatRunning) setAsking(true);
				else bridge?.install();
				return;
			case "later":
				bridge?.later?.();
				return;
			case "install-when-idle":
				setAsking(false);
				bridge?.installWhenIdle?.();
				return;
			case "cancel-wait":
				bridge?.cancelWait?.();
				return;
			case "back":
				setAsking(false);
				return;
		}
	};
	return (
		<UpdatePromptNote
			prompt={prompt}
			version={update?.kind === "ready" ? update.version : ""}
			onAction={run}
		/>
	);
}

/** The note itself: short copy, two buttons, detail in a tooltip. */
export function UpdatePromptNote({
	prompt,
	version,
	onAction,
}: {
	readonly prompt: UpdatePrompt;
	readonly version: string;
	readonly onAction: (action: UpdatePromptAction) => void;
}) {
	return (
		<div
			role="status"
			data-desktop-update="ready"
			data-update-version={version}
			className="pointer-events-none fixed right-4 bottom-4 z-[240] max-w-[min(24rem,calc(100vw-2rem))]"
		>
			<div
				className="pointer-events-auto flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border bg-background px-3 py-2 text-xs shadow-sm"
				title={prompt.tooltip ?? undefined}
			>
				<span className="font-medium text-foreground">{prompt.title}</span>
				<span className="ml-auto flex items-center gap-2">
					{prompt.secondary ? (
						<button
							type="button"
							data-update-action={prompt.secondary.kind}
							className="text-muted-foreground hover:text-foreground"
							onClick={() =>
								prompt.secondary && onAction(prompt.secondary.kind)
							}
						>
							{prompt.secondary.label}
						</button>
					) : null}
					<button
						type="button"
						data-update-action={prompt.primary.kind}
						className="rounded-md bg-primary px-2.5 py-1 font-medium text-primary-foreground"
						onClick={() => onAction(prompt.primary.kind)}
					>
						{prompt.primary.label}
					</button>
				</span>
			</div>
		</div>
	);
}
