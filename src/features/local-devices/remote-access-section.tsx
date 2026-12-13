import "./local-devices.css";
import { useCallback, useEffect, useState } from "react";
import { desktopBridge, type RemoteAccessEntry } from "#/domain/desktop-bridge";
import { type RemoteScope, SCOPE_LABEL } from "#/domain/remote-channel";
import { SettingsSwitch } from "../workspace/settings-switch";

/** The scopes Settings turns on and off one by one (Read and Chat come with Allow). */
const SWITCHED: readonly RemoteScope[] = ["edit", "terminal", "browser"];

const when = (at: number) =>
	new Date(at).toLocaleString([], {
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
	});

/**
 * The list itself: one row per browser allowed to use this computer, its last
 * use (until when it is allowed, in the tooltip), a switch for each scope a
 * person grants here, and Revoke.
 */
export function RemoteAccessList({
	entries,
	busy,
	onScope,
	onRevoke,
}: {
	/** Null until the app answered. */
	entries: readonly RemoteAccessEntry[] | null;
	busy: boolean;
	onScope: (id: string, scope: RemoteScope, on: boolean) => void;
	onRevoke: (id: string) => void;
}) {
	if (!entries) return null;
	if (!entries.length)
		return (
			<ul className="settings-group">
				<li className="settings-row" data-remote-empty>
					<div className="settings-row-text">
						<span className="settings-row-meta">No browsers yet.</span>
					</div>
				</li>
			</ul>
		);
	return (
		<ul className="settings-group">
			{entries.map((entry) => (
				<li
					className="settings-row remote-access-row"
					key={entry.id}
					data-remote-browser={entry.id}
				>
					<div className="settings-row-text">
						<span className="settings-row-title">
							{entry.label || "A browser"}
						</span>
						<span
							className="settings-row-meta"
							title={`Allowed until ${when(entry.until)}`}
						>
							{entry.lastUsed
								? `Last used ${when(entry.lastUsed)}`
								: "Not used yet"}
						</span>
					</div>
					<div className="settings-row-actions remote-access-scopes">
						{SWITCHED.map((scope) => (
							<span
								key={scope}
								className="remote-access-scope"
								data-scope={scope}
							>
								<span>{SCOPE_LABEL[scope]}</span>
								<SettingsSwitch
									size="sm"
									checked={entry.scopes.includes(scope)}
									disabled={busy}
									aria-label={`${SCOPE_LABEL[scope]} for ${entry.label || "this browser"}`}
									onCheckedChange={(on) => onScope(entry.id, scope, on)}
								/>
							</span>
						))}
						<button
							type="button"
							className="settings-secondary"
							disabled={busy}
							data-remote-revoke={entry.id}
							onClick={() => onRevoke(entry.id)}
						>
							Revoke
						</button>
					</div>
				</li>
			))}
		</ul>
	);
}

/**
 * Settings › This computer › Other devices: the browsers the person allowed
 * to use this computer from the web. Read and Chat come with Allow; Edit
 * files, Terminal and Control browser are granted here or when the computer
 * asks. Revoke ends the browser's access and its live sessions at once. Lazy:
 * loaded only inside the desktop app where the bridge has it.
 */
export default function RemoteAccessSection() {
	const bridge = desktopBridge()?.remoteAccess;
	const [entries, setEntries] = useState<readonly RemoteAccessEntry[] | null>(
		null,
	);
	const [busy, setBusy] = useState(false);
	const load = useCallback(async () => {
		if (bridge) setEntries(await bridge.list());
	}, [bridge]);
	useEffect(() => {
		if (!bridge) return;
		void load();
		const off = bridge.onChange(() => void load());
		window.addEventListener("focus", load);
		return () => {
			off();
			window.removeEventListener("focus", load);
		};
	}, [bridge, load]);
	if (!bridge) return null;
	const run = (work: Promise<readonly RemoteAccessEntry[]>) => {
		setBusy(true);
		void work.then(setEntries).finally(() => setBusy(false));
	};
	return (
		<section className="settings-section" data-kind="remote-access">
			<header className="settings-section-head">
				<div>
					<h3>Other devices</h3>
					<p
						className="settings-section-meta"
						title="Read and Chat come with Allow. Edit files, Terminal and Control browser are asked for here first. Revoke ends a browser's access and its live sessions at once."
					>
						Browsers you allowed to use this computer.
					</p>
				</div>
			</header>
			<RemoteAccessList
				entries={entries}
				busy={busy}
				onScope={(id, scope, on) => run(bridge.setScope(id, scope, on))}
				onRevoke={(id) => run(bridge.revoke(id))}
			/>
		</section>
	);
}
