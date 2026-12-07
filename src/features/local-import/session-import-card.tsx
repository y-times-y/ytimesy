import { Dialog } from "radix-ui";
import { type ElementType, useMemo } from "react";
import type { SessionScan } from "#/domain/agent-session-counts";
import { AGENT_SESSION_PLACES } from "#/domain/agent-sessions-view";
import {
	LOCAL_STORAGE_OFF_IMPORT_LINE,
	LOCAL_STORAGE_OFF_WHY,
} from "#/domain/local-first-active";
import { LOCAL_AGENTS } from "#/domain/local-import-view";
import {
	escapeAction,
	IMPORT_DETAIL,
	IMPORT_SUBTITLE,
	IMPORT_TITLE,
	type ImportAgentRow,
	importCardView,
	progressPercent,
	type SessionImportStatus,
} from "#/domain/session-import-view";
import { LocalAgentMark } from "./local-agent-mark";
import "./import-primary.css";
import "./session-import-card.css";

type CardProps = {
	readonly scan: SessionScan;
	readonly status: SessionImportStatus;
	readonly onImport: () => void;
	readonly onCancel: () => void;
	readonly onChoose: () => void;
	/** Setup only: pass on the import. Esc does the same. */
	readonly onSkip?: () => void;
	/** Where there is no Skip (a plain modal): close it. */
	readonly onClose?: () => void;
};

/**
 * The one card that offers the bulk import of coding-agent sessions: a modal
 * window in the setup step (SessionImportModal) and the same body as a panel in
 * Settings > Coding sessions (SessionImportCard), with the same words. One row
 * per agent with its mark and count, a total, and Import as the primary button.
 */
export function SessionImportBody({
	scan,
	status,
	onImport,
	onCancel,
	onChoose,
	onSkip,
	onClose,
	Title = "h2",
	Description = "p",
}: CardProps & {
	/** The modal passes the dialog's own title and description elements. */
	readonly Title?: ElementType;
	readonly Description?: ElementType;
}) {
	const view = useMemo(() => importCardView(scan, status), [scan, status]);
	const dismiss = onSkip ?? onClose;
	const subtitle =
		view.kind === "off" ? (
			<Description className="sic-sub" title={LOCAL_STORAGE_OFF_WHY}>
				{LOCAL_STORAGE_OFF_IMPORT_LINE}
			</Description>
		) : view.kind === "scanning" ? (
			<Description className="sic-sub">
				Looking for your coding sessions…
			</Description>
		) : view.kind === "error" ? (
			<Description className="sic-sub" role="alert">
				Could not read the sessions on this computer.
			</Description>
		) : view.kind === "none" ? (
			<Description className="sic-sub">No coding sessions found</Description>
		) : (
			<Description className="sic-sub" title={IMPORT_DETAIL}>
				{IMPORT_SUBTITLE}
			</Description>
		);
	const rows =
		view.kind === "found" || view.kind === "importing" || view.kind === "done"
			? view.rows
			: null;
	return (
		<div className="sic-body" data-state={view.kind}>
			<div className="sic-head">
				<Title className="sic-title">{IMPORT_TITLE}</Title>
				{subtitle}
			</div>
			{view.kind === "scanning" ? <SkeletonRows /> : null}
			{rows ? <AgentRows rows={rows} /> : null}
			{view.kind === "found" ? (
				<div className="sic-total">
					<span>Total</span>
					<span>{view.heading}</span>
				</div>
			) : null}
			{view.kind === "done" ? (
				<div className="sic-total">
					<span>{view.heading}</span>
				</div>
			) : null}
			{view.kind === "importing" ? (
				<div className="sic-progress" title={IMPORT_DETAIL}>
					<p className="sic-progress-line">{view.line}</p>
					<span
						className="sic-bar"
						role="progressbar"
						aria-valuemin={0}
						aria-valuemax={100}
						aria-valuenow={progressPercent(status)}
						aria-label="Import progress"
					>
						<span
							style={{
								width: `${progressPercent(status)}%`,
							}}
						/>
					</span>
				</div>
			) : null}
			{view.kind === "importing" || view.kind === "done" ? (
				view.failedLine ? (
					<p
						className="sic-note"
						title="Their original files could not be read. They stay listed and are tried again on the next import."
					>
						{view.failedLine}
					</p>
				) : null
			) : null}
			{view.kind === "found" ||
			view.kind === "importing" ||
			view.kind === "done" ? (
				<div className="sic-foot">
					{view.kind !== "importing" ? (
						<button type="button" className="sic-link" onClick={onChoose}>
							Choose sessions
						</button>
					) : null}
					<span className="sic-spacer" />
					{view.kind === "importing" ? (
						<button
							type="button"
							className="sic-btn sic-ghost"
							onClick={onCancel}
						>
							Cancel
						</button>
					) : null}
					{view.kind === "found" && dismiss ? (
						<button
							type="button"
							className="sic-btn sic-ghost"
							onClick={dismiss}
						>
							{onSkip ? "Skip" : "Close"}
						</button>
					) : null}
					{view.kind === "done" && dismiss && !view.action ? (
						<button
							type="button"
							className="sic-btn sic-ghost"
							onClick={dismiss}
						>
							Done
						</button>
					) : null}
					{view.kind === "found" || (view.kind === "done" && view.action) ? (
						<button
							type="button"
							className="sic-btn sic-primary"
							data-primary
							onClick={onImport}
							title={IMPORT_DETAIL}
						>
							{view.action}
						</button>
					) : null}
				</div>
			) : null}
		</div>
	);
}

function AgentRows({ rows }: { readonly rows: readonly ImportAgentRow[] }) {
	return (
		<ul className="sic-rows" aria-label="Detected sessions">
			{rows.map((row) => (
				<li
					key={row.agent}
					className="sic-row"
					title={AGENT_SESSION_PLACES[row.agent]}
				>
					<span className="sic-logo" data-agent={row.agent}>
						<LocalAgentMark agent={row.agent} size={18} />
					</span>
					<span className="sic-name">{row.name}</span>
					<span className="sic-count">{row.label}</span>
				</li>
			))}
		</ul>
	);
}

/** Three placeholder rows at the real rows' height while the scan runs. */
function SkeletonRows() {
	return (
		<ul className="sic-rows sic-skeleton" aria-busy="true" aria-hidden="true">
			{LOCAL_AGENTS.slice(0, 3).map((agent) => (
				<li key={agent} className="sic-row">
					<span className="sic-logo">
						<span />
					</span>
					<span className="sic-name">
						<span />
					</span>
					<span className="sic-count">
						<span />
					</span>
				</li>
			))}
		</ul>
	);
}

/** Settings: the body as an inline panel. */
export function SessionImportCard(props: CardProps) {
	return (
		<section
			className="sic sic-panel"
			aria-label="Import coding sessions"
			data-presentation="panel"
		>
			<SessionImportBody {...props} />
		</section>
	);
}

/**
 * Setup: the body as a modal window. Radix traps focus, closes on Esc (which is
 * Skip here, and nothing while an import runs), labels the dialog by its title
 * and returns focus on close. It mounts only after the scan found something and
 * only on the client, so the server HTML never has it and nothing snaps.
 */
export function SessionImportModal({
	open = true,
	...props
}: CardProps & { readonly open?: boolean }) {
	const kind = importCardView(props.scan, props.status).kind;
	const canSkip = Boolean(props.onSkip);
	return (
		<Dialog.Root open={open}>
			<Dialog.Portal>
				<Dialog.Overlay className="sic-overlay" />
				<Dialog.Content
					className="sic-modal sic"
					data-presentation="modal"
					onOpenAutoFocus={(event) => {
						const primary = (
							event.currentTarget as HTMLElement
						).querySelector<HTMLElement>("[data-primary]");
						if (primary) {
							event.preventDefault();
							primary.focus();
						}
					}}
					onEscapeKeyDown={(event) => {
						const action = escapeAction(kind, canSkip);
						if (action === "none") return event.preventDefault();
						if (action === "skip") props.onSkip?.();
						else props.onClose?.();
					}}
					onPointerDownOutside={(event) => event.preventDefault()}
					onInteractOutside={(event) => event.preventDefault()}
				>
					<SessionImportBody
						{...props}
						Title={Dialog.Title}
						Description={Dialog.Description}
					/>
				</Dialog.Content>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
