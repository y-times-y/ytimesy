import { useQuery } from "@tanstack/react-query";
import { RefreshCw, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useState } from "react";
import type { AgentSessionRow } from "#/domain/agent-sessions-view";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	LOCAL_STORAGE_OFF_LINE,
	LOCAL_STORAGE_OFF_WHY,
	localFirstActive,
} from "#/domain/local-first-active";
import { AgentSessionList } from "./agent-session-list";
import "./agent-session-list.css";

/**
 * "Continue a session": a sheet over the new-chat composer that lists the
 * coding-agent sessions on this computer. Loaded on demand (nothing here is in
 * the page's first bundle) and read only when it opens. The titles are content:
 * they come from the desktop app to this page and nowhere else.
 */
export function ContinueAgentSessionDialog({
	open,
	onOpenChange,
	currentFolder,
	onChoose,
	children,
}: {
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
	/** The folder of the project the draft is in: its sessions come first. */
	readonly currentFolder?: string | null;
	readonly onChoose: (session: AgentSessionRow) => void;
	/** The step after a choice (the import), shown in place of the list. */
	readonly children?: React.ReactNode;
}) {
	const [query, setQuery] = useState("");
	const active = localFirstActive(desktopBridge());
	const sessions = useQuery({
		queryKey: ["agent-sessions"],
		enabled: open && active,
		staleTime: 20_000,
		gcTime: 60_000,
		retry: false,
		queryFn: ({ signal: _signal }) => {
			const list = desktopBridge()?.local?.agentSessions?.list;
			if (!list) throw new Error("This app version cannot list sessions.");
			return list();
		},
	});
	return (
		<Dialog.Root open={open} onOpenChange={onOpenChange}>
			<Dialog.Portal>
				<Dialog.Overlay className="agent-session-dialog-overlay" />
				<Dialog.Content
					className="agent-session-dialog"
					aria-describedby={undefined}
				>
					<div className="agent-session-dialog-head">
						<Dialog.Title>Continue a session</Dialog.Title>
						<button
							type="button"
							className="agent-session-dialog-icon"
							onClick={() => void sessions.refetch()}
							disabled={sessions.isFetching}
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
					) : (
						children ?? (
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
								{sessions.data ? (
									<AgentSessionList
										answer={sessions.data}
										query={query}
										currentFolder={currentFolder ?? null}
										now={Date.now()}
										onChoose={onChoose}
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
						)
					)}
				</Dialog.Content>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
