import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import {
	agentSessionCounts,
	countLabel,
	type SessionScan,
	sessionPlacesLine,
} from "#/domain/agent-session-counts";
import type { PreparedImportView } from "#/domain/agent-sessions-view";
import {
	LOCAL_STORAGE_OFF_IMPORT_LINE,
	LOCAL_STORAGE_OFF_WHY,
} from "#/domain/local-first-active";
import { LOCAL_AGENT_NAMES, LOCAL_AGENTS } from "#/domain/local-import-view";
import type { SessionImportStatus } from "#/domain/session-import-view";
import {
	lastCheckedLine,
	type SessionSyncStatus,
	SYNC_LABEL,
	SYNC_TOOLTIP,
} from "#/domain/session-sync-view";
import { SettingsSwitch } from "../workspace/settings-switch";
import { LazySessionDialog } from "./lazy-session-dialog";
import { LocalAgentMark } from "./local-agent-mark";
import { SessionImportCard } from "./session-import-card";
import { preloadSessionDialogCode } from "./session-warm";
import { useSessionImport } from "./use-session-import";
import { useAllowedFolders, useSessionScan } from "./use-session-scan";
import { useSessionSync } from "./use-session-sync";

const DETAILS = `Read on this computer only. Nothing is sent to ytimesy.\n${sessionPlacesLine()}`;

/** "1 session" or "32 sessions". */
const sessionsText = (label: string, count: number) =>
	`${label} ${count === 1 ? "session" : "sessions"}`;

/**
 * Settings > Coding sessions, from plain props: one row per coding agent with
 * what was found on this computer and a Browse button that opens the dialog
 * for that agent. Counts only; the titles stay in the dialog.
 */
export function CodingSessionsView({
	scan,
	status,
	refreshing,
	onBrowse,
	onRefresh,
	onImport,
	onCancel,
	onChoose,
	sync,
}: {
	/** Keeping the sessions up to date by itself: absent where it does not exist (a browser, an older app). */
	readonly sync?: {
		readonly status: SessionSyncStatus;
		readonly now: number;
		readonly onSet: (enabled: boolean) => void;
	};
	readonly scan: SessionScan;
	readonly status: SessionImportStatus;
	readonly onImport: () => void;
	readonly onCancel: () => void;
	readonly onChoose: () => void;
	readonly refreshing: boolean;
	readonly onBrowse: (agent: (typeof LOCAL_AGENTS)[number]) => void;
	readonly onRefresh: () => void;
}) {
	return (
		<section className="settings-section" aria-label="Coding sessions">
			<header className="settings-section-head">
				<div>
					<h3>Coding sessions</h3>
					<p title={DETAILS}>Continue a coding agent's session here.</p>
				</div>
				{scan.kind !== "off" ? (
					<button
						type="button"
						className="settings-secondary"
						onClick={onRefresh}
						disabled={refreshing || scan.kind === "scanning"}
						title="Read the sessions again"
						aria-label="Read the sessions again"
					>
						<RefreshCw size={14} aria-hidden="true" />
					</button>
				) : null}
			</header>
			{scan.kind === "off" ? (
				<p className="settings-copy" title={LOCAL_STORAGE_OFF_WHY}>
					{LOCAL_STORAGE_OFF_IMPORT_LINE}
				</p>
			) : scan.kind === "error" ? (
				<p className="settings-copy" role="alert">
					Could not read the sessions on this computer.
				</p>
			) : (
				<>
					<SessionImportCard
						scan={scan}
						status={status}
						onImport={onImport}
						onCancel={onCancel}
						onChoose={onChoose}
					/>
					{sync ? <SyncRow {...sync} /> : null}
					<div className="settings-group">
						{scan.kind === "scanning"
							? LOCAL_AGENTS.map((agent) => (
									<Row key={agent} agent={agent} meta="Looking…" />
								))
							: agentSessionCounts(scan.answer).map((entry) => (
									<Row
										key={entry.agent}
										agent={entry.agent}
										place={entry.place}
										meta={
											entry.state === "found"
												? sessionsText(
														countLabel(entry.count, scan.answer),
														entry.count,
													)
												: entry.state === "error"
													? (entry.message ?? "Could not read")
													: "None found"
										}
										problem={entry.state === "error"}
										onBrowse={
											entry.state === "found"
												? () => onBrowse(entry.agent)
												: undefined
										}
									/>
								))}
					</div>
				</>
			)}
		</section>
	);
}

/** One switch: "Keep my coding sessions up to date", with when it last looked. */
function SyncRow({
	status,
	now,
	onSet,
}: {
	readonly status: SessionSyncStatus;
	readonly now: number;
	readonly onSet: (enabled: boolean) => void;
}) {
	const line = lastCheckedLine(status, now);
	return (
		<div className="settings-group" data-kind="session-sync">
			<div className="settings-row">
				<div className="settings-row-text">
					<label
						htmlFor="session-sync-switch"
						className="settings-row-title"
						title={SYNC_TOOLTIP}
					>
						{SYNC_LABEL}
					</label>
					{line ? (
						<span className="settings-row-meta" data-kind="session-sync-line">
							{line}
						</span>
					) : null}
				</div>
				<div className="settings-row-actions">
					<SettingsSwitch
						id="session-sync-switch"
						checked={status.enabled === true}
						onCheckedChange={onSet}
						title={SYNC_TOOLTIP}
					/>
				</div>
			</div>
		</div>
	);
}

function Row({
	agent,
	meta,
	place,
	problem,
	onBrowse,
}: {
	readonly agent: (typeof LOCAL_AGENTS)[number];
	readonly meta: string;
	readonly place?: string;
	readonly problem?: boolean;
	readonly onBrowse?: () => void;
}) {
	return (
		<div className="settings-row" data-agent={agent}>
			<div className="settings-row-main">
				<span className="settings-row-icon">
					<LocalAgentMark agent={agent} size={16} />
				</span>
				<div className="settings-row-text">
					<span className="settings-row-title">{LOCAL_AGENT_NAMES[agent]}</span>
					<span
						className="settings-row-meta"
						title={place ? `Looks in ${place}` : undefined}
						role={problem ? "alert" : undefined}
					>
						{meta}
					</span>
				</div>
			</div>
			{onBrowse ? (
				<div className="settings-row-actions">
					<button
						type="button"
						className="settings-secondary"
						onClick={onBrowse}
						onPointerEnter={preloadSessionDialogCode}
						onFocus={preloadSessionDialogCode}
					>
						Browse
					</button>
				</div>
			) : null}
		</div>
	);
}

/**
 * The desktop app's Settings > Coding sessions: the view above on the app's
 * own scan, with the shared dialog for Browse. A chosen session goes to the
 * new-chat composer through `onSessionReady`.
 */
export function CodingSessionsSettings({
	onSessionReady,
}: {
	readonly onSessionReady: (prepared: PreparedImportView) => void;
}) {
	const { scan, refetch, fetching } = useSessionScan();
	const bulk = useSessionImport(scan.kind !== "off", scan.kind);
	const sync = useSessionSync(scan.kind !== "off");
	// The "last checked" line reads the clock: kept fresh while Settings is open.
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, []);
	const folders = useAllowedFolders(scan.kind !== "off");
	const [browsing, setBrowsing] = useState<
		(typeof LOCAL_AGENTS)[number] | "all" | null
	>(null);
	return (
		<>
			<CodingSessionsView
				scan={scan}
				status={bulk.status}
				refreshing={fetching}
				onBrowse={setBrowsing}
				onRefresh={refetch}
				onImport={bulk.start}
				onCancel={bulk.cancel}
				onChoose={() => setBrowsing("all")}
				{...(sync.status
					? { sync: { status: sync.status, now, onSet: sync.set } }
					: {})}
			/>
			{browsing ? (
				<LazySessionDialog
					{...(browsing === "all" ? {} : { agent: browsing })}
					onOpenChange={(open) => {
						if (!open) setBrowsing(null);
					}}
					allowedFolders={folders}
					onReady={onSessionReady}
				/>
			) : null}
		</>
	);
}
