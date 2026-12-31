import { useEffect, useState } from "react";
import { type DesktopAbout, desktopBridge } from "#/domain/desktop-bridge";
import { type AppUpdateView, updateStatusLine } from "#/domain/desktop-update";
import { desktopVersionLine } from "#/domain/desktop-version";
import { startDesktopUpdate } from "#/features/workspace/desktop-updating";
import { SettingsSwitch } from "#/features/workspace/settings-switch";

/**
 * Settings › This computer › App updates: the app's version, channel and
 * build (copyable), what the last check found ("You're up to date",
 * "Downloading update", "Update ready", "Update failed. Try again") and a
 * manual "Check for updates", then the Early access switch. Updates check by themselves; this is the only
 * place a failure is shown. Where the app does not update itself (an
 * unpackaged run) only the version row shows ("About"); nothing in an older
 * app. Lazy: loaded only inside the desktop app.
 */
export default function AppUpdatesSection() {
	const bridge = desktopBridge();
	const updates = bridge?.updates;
	const [update, setUpdate] = useState<AppUpdateView | null>(null);
	const [about, setAbout] = useState<DesktopAbout | null>(null);
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		let live = true;
		void bridge?.about?.().then((value) => {
			if (live) setAbout(value);
		});
		return () => {
			live = false;
		};
	}, [bridge]);
	useEffect(() => {
		if (!updates) return;
		let live = true;
		void updates.state().then((state) => {
			if (live) setUpdate(state);
		});
		const off = updates.onState((state) => {
			setUpdate(state);
			// The channel can also change in the menu (Help > Updates).
			void bridge?.about?.().then((value) => {
				if (live) setAbout(value);
			});
		});
		return () => {
			live = false;
			off();
		};
	}, [updates, bridge]);
	if (!bridge) return null;
	const live = updates && update && update.kind !== "off" ? update : null;
	// Where the app does not update itself the version still shows.
	if (!live && !about) return null;
	const line = about ? desktopVersionLine(about) : bridge.appVersion;
	const busy =
		live?.kind === "checking" ||
		live?.kind === "downloading" ||
		live?.kind === "installing";
	const status = live ? updateStatusLine(live, about?.channel ?? null) : null;
	return (
		<section className="settings-section" data-kind="app-updates">
			<header className="settings-section-head">
				<div>
					<h3>{live ? "App updates" : "About"}</h3>
				</div>
			</header>
			<ul className="settings-group">
				<li className="settings-row" aria-label="ytimesy app">
					<div className="settings-row-main">
						<div className="settings-row-text">
							<span className="settings-row-title" data-app-version>
								ytimesy {line}
							</span>
							{live ? (
								<span
									className="settings-row-meta"
									data-update-status
									title="ytimesy looks for updates by itself and installs them when you quit."
								>
									{status ?? "Updates check by themselves"}
								</span>
							) : null}
						</div>
					</div>
					<div className="settings-row-actions">
						<button
							type="button"
							className="settings-secondary"
							data-copy-version
							onClick={() => {
								void navigator.clipboard
									?.writeText(`ytimesy ${line}`)
									.then(() => {
										setCopied(true);
										window.setTimeout(() => setCopied(false), 1500);
									})
									.catch(() => undefined);
							}}
						>
							{copied ? "Copied" : "Copy"}
						</button>
						{!live || !updates ? null : live.kind === "ready" ? (
							<button
								type="button"
								className="settings-secondary"
								onClick={() =>
									live.chatRunning
										? updates.installWhenIdle?.()
										: startDesktopUpdate(updates)
								}
								title={
									live.chatRunning
										? "A chat is still running here, so it updates when the chat finishes."
										: undefined
								}
							>
								{live.chatRunning
									? "Update when it finishes"
									: "Restart to update"}
							</button>
						) : live.kind === "manual" ? (
							<button
								type="button"
								className="settings-secondary"
								title="Updates need a signed build; download the new version from the website."
								onClick={() => updates.install()}
							>
								Download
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
				{live && about && updates?.setChannel ? (
					<li className="settings-row" aria-label="Early access">
						<div className="settings-row-main">
							<div className="settings-row-text">
								<span className="settings-row-title">Early access</span>
								<span className="settings-row-meta">
									Get new versions first
								</span>
							</div>
						</div>
						<div className="settings-row-actions">
							<SettingsSwitch
								aria-label="Early access"
								checked={about.channel === "beta"}
								disabled={live.kind === "installing"}
								onCheckedChange={(on) => {
									const channel = on ? "beta" : "stable";
									setAbout({ ...about, channel });
									void updates.setChannel?.(channel).then(setAbout);
								}}
							/>
						</div>
					</li>
				) : null}
			</ul>
		</section>
	);
}
