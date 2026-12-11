import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import type {
	AgentSessionRow,
	OpenedSessionView,
	PreparedImportView,
} from "#/domain/agent-sessions-view";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	LOCAL_STORAGE_OFF_LINE,
	LOCAL_STORAGE_OFF_WHY,
	useLocalFirstActive,
} from "#/domain/local-first-active";
import { LOCAL_AGENT_NAMES, type LocalAgent } from "#/domain/local-import-view";
import { adoptSession, wantsNewChat } from "./adopt-session";
import { AgentSessionList } from "./agent-session-list";
import "./agent-session-list.css";
import "./import-primary.css";
import { releaseModalLocks, withinTime } from "./modal-release";
import {
	AGENT_SESSIONS_KEY,
	agentSessionsQuery,
	refreshSessions,
} from "./use-session-scan";

/** Reading one session never sits longer than this on "Reading the session…". */
export const READ_LIMIT_MS = 15_000;
const SKELETON_ROWS = ["a", "b", "c", "d", "e", "f", "g", "h"];
const READ_FAILED = "Could not read that session. Try again.";

/** Shown once a read or import has taken a while. */
export const IMPORTING_LONG_LINE = "Importing, this can take a minute.";
const LONG_AFTER_MS = 3_000;

type Step =
	| { readonly phase: "reading" }
	| { readonly phase: "importing" }
	| {
			readonly phase: "error";
			readonly message: string;
			/** The session to read again. */
			readonly retry?: AgentSessionRow;
			readonly asNew?: boolean;
	  }
	| {
			readonly phase: "folder";
			readonly prepared: PreparedImportView;
			readonly message: string | null;
			/** The person asked for a second chat ("Import as new chat"). */
			readonly asNew: boolean;
	  };

/**
 * "Continue a session": a sheet over the new-chat composer that lists the
 * coding-agent sessions on this computer; choosing one reads it (one per
 * click) and hands it to the composer, which continues it on the first message.
 * Loaded on demand (nothing here is in the page's first bundle). The titles
 * are content: they come from the desktop app to this page and nowhere else.
 */
export function ContinueAgentSessionDialog({
	open,
	onOpenChange,
	currentFolder,
	allowedFolders,
	agent,
	onReady,
}: {
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
	/** The folder of the project the draft is in: its sessions come first. */
	readonly currentFolder?: string | null;
	/** The folders this computer lets chats work in. */
	readonly allowedFolders: readonly string[];
	/** Only this agent's sessions (Settings > Coding sessions). */
	readonly agent?: LocalAgent;
	/** A session is imported as a chat: open it. */
	readonly onReady: (opened: OpenedSessionView) => void;
}) {
	const [query, setQuery] = useState("");
	const [step, setStep] = useState<Step | null>(null);
	// The search box answers each key at once; the list follows a moment behind.
	const deferredQuery = useDeferredValue(query);
	const [bodyElement, setBodyElement] = useState<HTMLElement | null>(null);
	// Closed by any route (a parent closing with it too): leave no lock on the page.
	useEffect(
		() => () => {
			setTimeout(() => releaseModalLocks(), 80);
		},
		[],
	);
	const active = useLocalFirstActive();
	const queryClient = useQueryClient();
	const sessions = useQuery(agentSessionsQuery(open && active));
	const answer = useMemo(
		() =>
			sessions.data && agent
				? {
						...sessions.data,
						sessions: sessions.data.sessions.filter(
							(row) => row.agent === agent,
						),
						problems: sessions.data.problems.filter((p) => p.agent === agent),
					}
				: sessions.data,
		[sessions.data, agent],
	);

	// One clock per answer, not one per render.
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new answer is a new moment.
	const now = useMemo(() => Date.now(), [answer]);

	const [longWait, setLongWait] = useState(false);
	const waiting = step?.phase === "reading" || step?.phase === "importing";
	useEffect(() => {
		setLongWait(false);
		if (!waiting) return;
		const timer = setTimeout(() => setLongWait(true), LONG_AFTER_MS);
		return () => clearTimeout(timer);
	}, [waiting]);

	async function ready(
		prepared: PreparedImportView,
		folder: string,
		asNew: boolean,
	) {
		if (folder !== prepared.folder) {
			setStep({
				phase: "folder",
				prepared,
				message: `Pick the session's folder: ${prepared.display}`,
				asNew,
			});
			return;
		}
		// The chat is made now, by the app (the bulk import's own writes); the
		// page opens it. The wait is shown, never a blank page.
		setStep({ phase: "importing" });
		try {
			const answer = await adoptSession(
				desktopBridge()?.local?.agentSessions,
				prepared.importId,
				asNew,
			);
			if (!answer?.ok) {
				setStep({ phase: "error", message: answer?.message ?? READ_FAILED });
				return;
			}
			// The row stops saying the original is newer: the list is read again.
			if (asNew)
				void queryClient.invalidateQueries({ queryKey: AGENT_SESSIONS_KEY });
			onReady({ chatId: answer.chatId, folder: answer.folder });
			onOpenChange(false);
		} catch {
			setStep({ phase: "error", message: READ_FAILED });
		}
	}

	async function choose(session: AgentSessionRow, asNew = false) {
		const prepare = desktopBridge()?.local?.agentSessions?.prepare;
		if (!prepare) return;
		setStep({ phase: "reading" });
		try {
			const answer = await withinTime(
				prepare(session.id),
				READ_LIMIT_MS,
				"late" as const,
			);
			if (answer === "late") {
				setStep({
					phase: "error",
					message: READ_FAILED,
					retry: session,
					asNew,
				});
				return;
			}
			if (!answer.ok) {
				setStep({ phase: "error", message: answer.message });
				return;
			}
			const { prepared } = answer;
			// The app allowed the session's folder already (it exists, or the first message will create it).
			if (prepared.folderGone || prepared.folderAllowed) {
				void queryClient.invalidateQueries({
					queryKey: ["local-allowed-folders"],
				});
			} else if (!allowedFolders.includes(prepared.folder)) {
				setStep({ phase: "folder", prepared, message: null, asNew });
				return;
			}
			await ready(prepared, prepared.folder, asNew);
		} catch {
			setStep({ phase: "error", message: READ_FAILED, retry: session, asNew });
		}
	}

	async function addFolder(prepared: PreparedImportView, asNew: boolean) {
		const local = desktopBridge()?.local;
		const picked = await local?.addFolder().catch(() => null);
		if (!picked?.folder) return;
		void ready(prepared, picked.folder, asNew);
	}

	return (
		<Dialog.Root
			open={open}
			onOpenChange={(next) => {
				if (!next) setStep(null);
				onOpenChange(next);
			}}
		>
			<Dialog.Portal>
				<Dialog.Overlay className="agent-session-dialog-overlay" />
				<Dialog.Content
					className="agent-session-dialog"
					aria-describedby={undefined}
				>
					<div className="agent-session-dialog-head">
						<Dialog.Title>
							{agent
								? `${LOCAL_AGENT_NAMES[agent]} sessions`
								: "Continue a session"}
						</Dialog.Title>
						<button
							type="button"
							className="agent-session-dialog-icon"
							onClick={() => void refreshSessions(queryClient)}
							disabled={sessions.isFetching || !active}
							title="Read the sessions again"
							aria-label="Refresh"
						>
							<RefreshCw size={14} aria-hidden="true" />
						</button>
						<Dialog.Close
							className="agent-session-dialog-icon"
							aria-label="Close"
						>
							<X size={14} aria-hidden="true" />
						</Dialog.Close>
					</div>
					{!active ? (
						<p
							className="agent-session-dialog-status"
							title={LOCAL_STORAGE_OFF_WHY}
						>
							{LOCAL_STORAGE_OFF_LINE}
						</p>
					) : step?.phase === "reading" || step?.phase === "importing" ? (
						<p className="agent-session-dialog-status" role="status">
							{longWait
								? IMPORTING_LONG_LINE
								: step.phase === "reading"
									? "Reading the session…"
									: "Importing the session…"}
						</p>
					) : step?.phase === "error" ? (
						<>
							<p className="agent-session-dialog-status" role="alert">
								{step.message}
							</p>
							<div className="agent-session-dialog-actions">
								<button type="button" onClick={() => setStep(null)}>
									Back
								</button>
								{step.retry ? (
									<button
										type="button"
										data-primary
										onClick={() =>
											void choose(step.retry as AgentSessionRow, step.asNew)
										}
									>
										Try again
									</button>
								) : null}
							</div>
						</>
					) : step?.phase === "folder" ? (
						<>
							<p className="agent-session-dialog-status" role="status">
								{step.message ??
									`This folder is not one of your projects yet: ${step.prepared.display}`}
							</p>
							<div className="agent-session-dialog-actions">
								<button type="button" onClick={() => setStep(null)}>
									Back
								</button>
								<button
									type="button"
									data-primary
									onClick={() => void addFolder(step.prepared, step.asNew)}
								>
									Add folder
								</button>
							</div>
						</>
					) : (
						<>
							<input
								className="agent-session-dialog-search"
								type="search"
								placeholder="Search by title, folder or branch"
								aria-label="Search sessions"
								value={query}
								onChange={(event) => setQuery(event.target.value)}
							/>
							<div className="agent-session-dialog-body" ref={setBodyElement}>
								{answer ? (
									<AgentSessionList
										answer={answer}
										agents={agent ? [agent] : undefined}
										query={deferredQuery}
										currentFolder={currentFolder ?? null}
										now={now}
										scrollElement={bodyElement}
										onChoose={(session) => void choose(session)}
										onImportAsNew={(session) =>
											void choose(session, wantsNewChat(session, true))
										}
									/>
								) : sessions.isError ? (
									<p className="agent-session-dialog-status" role="alert">
										Could not read the sessions on this computer.
									</p>
								) : (
									<div
										className="agent-sessions-skeleton"
										role="status"
										aria-label="Looking for sessions"
									>
										{SKELETON_ROWS.map((key) => (
											<span key={key} className="agent-sessions-skel" />
										))}
									</div>
								)}
							</div>
						</>
					)}
				</Dialog.Content>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
