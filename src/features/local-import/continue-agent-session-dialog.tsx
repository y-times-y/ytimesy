import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useMemo, useState } from "react";
import type {
	AgentSessionRow,
	PreparedImportView,
} from "#/domain/agent-sessions-view";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	LOCAL_STORAGE_OFF_LINE,
	LOCAL_STORAGE_OFF_WHY,
	useLocalFirstActive,
} from "#/domain/local-first-active";
import { LOCAL_AGENT_NAMES, type LocalAgent } from "#/domain/local-import-view";
import { AgentSessionList } from "./agent-session-list";
import "./agent-session-list.css";
import "./import-primary.css";
import { agentSessionsQuery, refreshSessions } from "./use-session-scan";

type Step =
	| { readonly phase: "reading" }
	| { readonly phase: "error"; readonly message: string }
	| {
			readonly phase: "folder";
			readonly prepared: PreparedImportView;
			readonly message: string | null;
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
	/** A session is read and its folder is allowed: the draft continues it. */
	readonly onReady: (prepared: PreparedImportView) => void;
}) {
	const [query, setQuery] = useState("");
	const [step, setStep] = useState<Step | null>(null);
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

	function ready(prepared: PreparedImportView, folder: string) {
		if (folder !== prepared.folder) {
			setStep({
				phase: "folder",
				prepared,
				message: `Pick the session's folder: ${prepared.display}`,
			});
			return;
		}
		onReady(prepared);
		onOpenChange(false);
	}

	async function choose(session: AgentSessionRow) {
		const prepare = desktopBridge()?.local?.agentSessions?.prepare;
		if (!prepare) return;
		setStep({ phase: "reading" });
		try {
			const answer = await prepare(session.id);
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
				setStep({ phase: "folder", prepared, message: null });
				return;
			}
			ready(prepared, prepared.folder);
		} catch {
			setStep({ phase: "error", message: "Could not read that session." });
		}
	}

	async function addFolder(prepared: PreparedImportView) {
		const local = desktopBridge()?.local;
		const picked = await local?.addFolder().catch(() => null);
		if (!picked?.folder) return;
		ready(prepared, picked.folder);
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
					) : step?.phase === "reading" ? (
						<p className="agent-session-dialog-status">Reading the session…</p>
					) : step?.phase === "error" ? (
						<>
							<p className="agent-session-dialog-status" role="alert">
								{step.message}
							</p>
							<div className="agent-session-dialog-actions">
								<button type="button" onClick={() => setStep(null)}>
									Back
								</button>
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
									onClick={() => void addFolder(step.prepared)}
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
							<div className="agent-session-dialog-body">
								{answer ? (
									<AgentSessionList
										answer={answer}
										agents={agent ? [agent] : undefined}
										query={query}
										currentFolder={currentFolder ?? null}
										now={Date.now()}
										onChoose={(session) => void choose(session)}
									/>
								) : sessions.isError ? (
									<p className="agent-session-dialog-status" role="alert">
										Could not read the sessions on this computer.
									</p>
								) : (
									<p className="agent-session-dialog-status">Looking…</p>
								)}
							</div>
						</>
					)}
				</Dialog.Content>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
