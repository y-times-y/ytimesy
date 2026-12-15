import "./local-devices.css";
import { useCallback, useEffect, useState } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	COMPUTER_TOOL_LABEL,
	COMPUTER_USE_BLURB,
	COMPUTER_USE_FOOTNOTE,
	type ComputerAuditEntry,
	type ComputerUseStatus,
	computerUseView,
} from "#/domain/local-computer";
import { SettingsSwitch } from "../workspace/settings-switch";

const when = (at: number) =>
	new Date(at).toLocaleString([], {
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
	});

/**
 * Settings › This computer › Computer use: the switch (off by default), the
 * two macOS permissions as the helper itself reports them, with buttons that
 * open the right System Settings pane, and the local activity list (app, what
 * it did, when: never what was seen or typed). Mac only; lazy: loaded only
 * inside the desktop app where the bridge has it.
 */
export default function ComputerUseSection() {
	const bridge = desktopBridge()?.computer;
	const [status, setStatus] = useState<ComputerUseStatus | null>(null);
	const [audit, setAudit] = useState<readonly ComputerAuditEntry[]>([]);
	const [always, setAlways] = useState<
		readonly { name: string; bundleId: string }[]
	>([]);
	const [busy, setBusy] = useState(false);
	const [open, setOpen] = useState(false);

	const load = useCallback(async () => {
		if (!bridge) return;
		const next = await bridge.status();
		setStatus(next);
		if (next.enabled) setAudit(await bridge.audit());
		setAlways((await bridge.alwaysAllowed?.()) ?? []);
	}, [bridge]);

	useEffect(() => {
		if (!bridge) return;
		void load();
		// Coming back from System Settings: ask the helper again what it was allowed.
		const refresh = () => {
			void bridge.status().then((current) => {
				if (current.enabled)
					void bridge.refresh().then((next) => {
						setStatus(next);
					});
			});
		};
		window.addEventListener("focus", refresh);
		const off = bridge.onEvent((event) => {
			if (event.kind === "status") void load();
		});
		return () => {
			window.removeEventListener("focus", refresh);
			off();
		};
	}, [bridge, load]);

	const view = computerUseView(status);
	if (!bridge || !view) return null;
	return (
		<section className="settings-section" data-kind="computer-use">
			<header className="settings-section-head">
				<div>
					<h3>Computer use</h3>
					<p className="settings-section-meta">{COMPUTER_USE_BLURB}</p>
				</div>
			</header>
			<ul className="settings-group">
				<li className="settings-row">
					<div className="settings-row-text">
						<label htmlFor="computer-use" className="settings-row-title">
							Computer use
						</label>
						<span className="settings-row-meta" data-computer-meta>
							{view.switchMeta}
						</span>
					</div>
					<div className="settings-row-actions">
						<SettingsSwitch
							id="computer-use"
							size="sm"
							checked={view.enabled}
							disabled={busy}
							aria-label="Computer use"
							onCheckedChange={(enabled) => {
								setBusy(true);
								void bridge
									.setEnabled(enabled)
									.then((next) => {
										setStatus(next);
										if (next.enabled) void bridge.audit().then(setAudit);
									})
									.finally(() => setBusy(false));
							}}
						/>
					</div>
				</li>
				{view.permissions.map((row) => (
					<li
						className="settings-row"
						key={row.key}
						data-permission={row.key}
						data-allowed={
							row.allowed === null ? "unknown" : String(row.allowed)
						}
					>
						<div className="settings-row-text">
							<span className="settings-row-title">{row.label}</span>
							<span className="settings-row-meta">
								{row.allowed === null
									? "Not checked yet"
									: row.allowed
										? "Allowed"
										: "Not allowed"}
							</span>
						</div>
						<div className="settings-row-actions">
							{row.allowed ? null : (
								<button
									type="button"
									className="settings-secondary"
									onClick={() => bridge.openPane(row.key)}
								>
									Open System Settings
								</button>
							)}
						</div>
					</li>
				))}
				{view.line ? (
					<li className="settings-row" role="note" data-computer-line>
						<div className="settings-row-text">
							<span className="settings-row-meta">{view.line}</span>
						</div>
						<div className="settings-row-actions">
							<button
								type="button"
								className="settings-secondary"
								onClick={() => void bridge.refresh().then(setStatus)}
							>
								Check again
							</button>
						</div>
					</li>
				) : null}
				{view.enabled ? (
					<li className="settings-row" data-computer-activity>
						<div className="settings-row-text">
							<span className="settings-row-title">Recent use</span>
							<span className="settings-row-meta">
								{audit.length
									? `${audit.length} on this computer. Nothing you saw or typed is kept.`
									: "Nothing yet."}
							</span>
						</div>
						<div className="settings-row-actions">
							{audit.length ? (
								<>
									<button
										type="button"
										className="settings-secondary"
										onClick={() => setOpen((value) => !value)}
									>
										{open ? "Hide" : "Show"}
									</button>
									<button
										type="button"
										className="settings-secondary"
										onClick={() =>
											void bridge.clearAudit().then(() => setAudit([]))
										}
									>
										Clear
									</button>
								</>
							) : null}
						</div>
					</li>
				) : null}
				{always.length ? (
					<li className="settings-row" data-computer-always>
						<div className="settings-row-text">
							<span className="settings-row-title">Always allowed</span>
							<span className="settings-row-meta">
								These apps are not asked about again. Terminals and password
								managers still are.
							</span>
						</div>
					</li>
				) : null}
				{always.map((entry) => (
					<li
						className="settings-row"
						key={entry.bundleId || entry.name}
						data-always-app={entry.bundleId || entry.name}
					>
						<div className="settings-row-text">
							<span className="settings-row-title">{entry.name}</span>
						</div>
						<div className="settings-row-actions">
							<button
								type="button"
								className="settings-secondary"
								aria-label={`Remove ${entry.name}`}
								onClick={() =>
									void bridge
										.removeAlwaysAllowed?.(entry.bundleId || entry.name)
										.then(setAlways)
								}
							>
								Remove
							</button>
						</div>
					</li>
				))}
			</ul>
			{view.enabled && open && audit.length ? (
				<ul className="computer-audit" aria-label="Recent computer use">
					{audit.slice(0, 50).map((entry) => (
						<li key={`${entry.at}-${entry.tool}-${entry.app}`}>
							<span>{when(entry.at)}</span>
							<span>
								{entry.app}: {COMPUTER_TOOL_LABEL[entry.tool] ?? entry.tool}
							</span>
							{entry.outcome === "allowed" ? null : (
								<span className="computer-audit-outcome">{entry.outcome}</span>
							)}
						</li>
					))}
				</ul>
			) : null}
			<p className="local-quiet" role="note">
				{COMPUTER_USE_FOOTNOTE}
			</p>
		</section>
	);
}
