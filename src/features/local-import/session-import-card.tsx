import { useMemo } from "react";
import type { SessionScan } from "#/domain/agent-session-counts";
import {
	LOCAL_STORAGE_OFF_IMPORT_LINE,
	LOCAL_STORAGE_OFF_WHY,
} from "#/domain/local-first-active";
import {
	IMPORT_DETAIL,
	importCardView,
	type SessionImportStatus,
} from "#/domain/session-import-view";
import "./session-import-card.css";

/**
 * The one card that offers the bulk import of coding-agent sessions, in the
 * setup step and in Settings > Coding sessions (same component, same words).
 * Counts only; Import is the primary button, Skip (setup only) is quiet, and
 * "Choose sessions" opens the per-session dialog.
 */
export function SessionImportCard({
	scan,
	status,
	onImport,
	onCancel,
	onChoose,
	onSkip,
}: {
	readonly scan: SessionScan;
	readonly status: SessionImportStatus;
	readonly onImport: () => void;
	readonly onCancel: () => void;
	readonly onChoose: () => void;
	/** Setup only: pass on the import. */
	readonly onSkip?: () => void;
}) {
	const view = useMemo(() => importCardView(scan, status), [scan, status]);
	return (
		<section
			className="session-import-card"
			aria-label="Import coding sessions"
			data-state={view.kind}
		>
			{view.kind === "off" ? (
				<p className="session-import-line" title={LOCAL_STORAGE_OFF_WHY}>
					{LOCAL_STORAGE_OFF_IMPORT_LINE}
				</p>
			) : view.kind === "scanning" ? (
				<p className="session-import-line">Looking for your coding sessions…</p>
			) : view.kind === "error" ? (
				<p className="session-import-line" role="alert">
					Could not read the sessions on this computer.
				</p>
			) : view.kind === "none" ? (
				<p className="session-import-line">No coding sessions found</p>
			) : view.kind === "importing" ? (
				<>
					<div className="session-import-text" title={IMPORT_DETAIL}>
						<p className="session-import-heading">{view.line}</p>
						{view.failedLine ? (
							<p
								className="session-import-line"
								title="These were skipped. The others were imported."
							>
								{view.failedLine}
							</p>
						) : null}
						<span
							className="session-import-bar"
							role="progressbar"
							aria-valuemin={0}
							aria-valuemax={status.runTotal}
							aria-valuenow={status.done}
							aria-label="Import progress"
						>
							<span
								style={{
									width: `${status.runTotal ? Math.round((status.done / status.runTotal) * 100) : 0}%`,
								}}
							/>
						</span>
					</div>
					<div className="session-import-actions">
						<button
							type="button"
							className="session-import-secondary"
							onClick={onCancel}
						>
							Cancel
						</button>
					</div>
				</>
			) : (
				<>
					<div className="session-import-text" title={IMPORT_DETAIL}>
						<p className="session-import-heading">{view.heading}</p>
						{view.kind === "found" ? (
							<p className="session-import-line">{view.split}</p>
						) : view.failedLine ? (
							<p
								className="session-import-line"
								title="These were skipped. The others were imported."
							>
								{view.failedLine}
							</p>
						) : null}
					</div>
					<div className="session-import-actions">
						{view.kind === "found" || view.action ? (
							<button
								type="button"
								className="session-import-primary"
								data-primary
								onClick={onImport}
								title={IMPORT_DETAIL}
							>
								{view.kind === "found" ? view.action : view.action}
							</button>
						) : null}
						{onSkip && view.kind === "found" ? (
							<button
								type="button"
								className="session-import-secondary"
								onClick={onSkip}
							>
								Skip
							</button>
						) : null}
						<button
							type="button"
							className="session-import-link"
							onClick={onChoose}
						>
							Choose sessions
						</button>
					</div>
				</>
			)}
		</section>
	);
}
