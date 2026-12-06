import { useEffect, useState } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";
import { type AppUpdateView, updateStatusLine } from "#/domain/desktop-update";

/**
 * Settings › This computer › App updates: the app's version, what the last
 * check found ("You're up to date", "Downloading update", "Update ready",
 * "Update failed. Try again") and a manual "Check for updates". Updates
 * check by themselves; this is the only place a failure is shown. Nothing
 * where the app does not update itself (an unpackaged run, an older app).
 * Lazy: loaded only inside the desktop app.
 */
export default function AppUpdatesSection() {
	const bridge = desktopBridge();
	const updates = bridge?.updates;
	const [update, setUpdate] = useState<AppUpdateView | null>(null);
	useEffect(() => {
		if (!updates) return;
		let live = true;
		void updates.state().then((state) => {
			if (live) setUpdate(state);
		});
		const off = updates.onState((state) => setUpdate(state));
		return () => {
			live = false;
			off();
		};
	}, [updates]);
	if (!bridge || !updates || !update || update.kind === "off") return null;
	const busy = update.kind === "checking" || update.kind === "downloading";
	const status = updateStatusLine(update);
	return (
		<section className="settings-section" data-kind="app-updates">
			<header className="settings-section-head">
				<div>
					<h3>App updates</h3>
				</div>
			</header>
			<ul className="settings-group">
				<li className="settings-row" aria-label="ytimesy app">
					<div className="settings-row-main">
						<div className="settings-row-text">
							<span className="settings-row-title">
								ytimesy {bridge.appVersion}
							</span>
							<span
								className="settings-row-meta"
								data-update-status
								title="ytimesy looks for updates by itself and installs them when you quit."
							>
								{status ?? "Updates check by themselves"}
							</span>
						</div>
					</div>
					<div className="settings-row-actions">
						{update.kind === "ready" ? (
							<button
								type="button"
								className="settings-secondary"
								onClick={() =>
									update.chatRunning
										? updates.installWhenIdle?.()
										: updates.install()
								}
								title={
									update.chatRunning
										? "A chat is still running here, so it installs when the chat finishes."
										: undefined
								}
							>
								{update.chatRunning
									? "Install when it finishes"
									: "Install now"}
							</button>
						) : (
							<button
								type="button"
								className="settings-secondary"
								disabled={busy}
								onClick={() => updates.check()}
							>
								Check for updates
							</button>
						)}
					</div>
				</li>
			</ul>
		</section>
	);
}
