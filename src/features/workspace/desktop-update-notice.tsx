import { useEffect, useState, useSyncExternalStore } from "react";
import {
	type AppUpdateView,
	type UpdatePrompt,
	type UpdatePromptAction,
	updatePrompt,
} from "#/domain/desktop-update";
import {
	desktopUpdating,
	noteDesktopUpdate,
	onDesktopUpdating,
	startDesktopUpdate,
} from "./desktop-updating";

/**
 * The desktop app's one update prompt, bottom right, once an update is
 * ready: "Update ready: ytimesy 0.2.0" with Restart to update and Remind me
 * later, then a full-window "Updating…" until the app quits. The app shell is updated only through its updater (the page always
 * comes from the server), so a page newer than the app is never reported as a problem.
 * The web's "A new version is available. Reload" (reconnecting-notice.tsx)
 * never shows in the desktop. Lazy: only the desktop app loads it, after
 * hydration; nothing of it is in the server HTML.
 */
export default function DesktopUpdateNotice() {
	const [update, setUpdate] = useState<AppUpdateView | null>(null);
	// Restart to update pressed while a local chat runs: the question about waiting.
	const [asking, setAsking] = useState(false);
	const [channel, setChannel] = useState<"stable" | "beta" | null>(null);
	useEffect(() => {
		const bridge = window.ytimesyDesktop?.updates;
		if (!bridge) return;
		let live = true;
		const readChannel = () =>
			void window.ytimesyDesktop?.about?.().then((about) => {
				if (live) setChannel(about.channel);
			});
		readChannel();
		void bridge.state().then((state) => {
			if (!live) return;
			setUpdate(state);
			noteDesktopUpdate(state);
		});
		const off = bridge.onState((state) => {
			readChannel();
			setUpdate(state);
			noteDesktopUpdate(state);
			if (state.kind !== "ready" || !state.chatRunning) setAsking(false);
		});
		return () => {
			live = false;
			off();
		};
	}, []);
	const updating = useSyncExternalStore(
		onDesktopUpdating,
		desktopUpdating,
		() => null,
	);
	if (updating) return <UpdatingScreen />;
	const prompt = updatePrompt({ update, asking, channel });
	if (!prompt) return null;
	const bridge = window.ytimesyDesktop?.updates;
	const run = (action: UpdatePromptAction) => {
		switch (action) {
			case "install":
				// A running local chat is never cut off: ask first (a required update
				// has no way to put it off, so it waits for the chat instead).
				if (update?.kind === "ready" && update.chatRunning) setAsking(true);
				else if (
					update?.kind === "required" &&
					update.ready &&
					update.chatRunning
				)
					bridge?.installWhenIdle?.();
				else if (
					bridge &&
					(update?.kind === "ready" ||
						(update?.kind === "required" && update.ready && !update.manual))
				)
					startDesktopUpdate(bridge);
				// Opens the download page, or starts a required update's download.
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
			version={
				update?.kind === "ready" ||
				update?.kind === "required" ||
				update?.kind === "manual"
					? update.version
					: ""
			}
			onAction={run}
		/>
	);
}

/** From the click until the app quits: the window closes on this, and the new version opens. */
export function UpdatingScreen() {
	return (
		<div
			role="status"
			data-desktop-update="updating"
			className="fixed inset-0 z-[400] grid place-items-center bg-background px-6"
		>
			<div className="flex flex-col items-center gap-2 text-center">
				<p className="font-semibold text-base text-foreground">Updating…</p>
				<p className="text-muted-foreground text-sm">
					ytimesy reopens by itself.
				</p>
			</div>
		</div>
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
	if (prompt.blocking)
		return <RequiredUpdateScreen prompt={prompt} onAction={onAction} />;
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

/**
 * "Update required": this version of the app is below the oldest one the
 * server still supports. It covers the page until the person updates, but
 * never the app's own menu: Quit always works.
 */
function RequiredUpdateScreen({
	prompt,
	onAction,
}: {
	readonly prompt: UpdatePrompt;
	readonly onAction: (action: UpdatePromptAction) => void;
}) {
	return (
		<div
			role="alertdialog"
			aria-modal="true"
			aria-label={prompt.title}
			data-desktop-update="required"
			className="fixed inset-0 z-[400] grid place-items-center bg-background px-6"
		>
			<div
				className="flex max-w-sm flex-col items-center gap-3 text-center"
				title={prompt.tooltip ?? undefined}
			>
				<h2 className="font-semibold text-base text-foreground">
					Update required
				</h2>
				<p className="text-muted-foreground text-sm">{prompt.title}</p>
				<button
					type="button"
					data-update-action={prompt.primary.kind}
					disabled={prompt.working === true}
					className="rounded-md bg-primary px-3 py-1.5 font-medium text-primary-foreground text-sm disabled:opacity-60"
					onClick={() => onAction(prompt.primary.kind)}
				>
					{prompt.primary.label}
				</button>
			</div>
		</div>
	);
}
