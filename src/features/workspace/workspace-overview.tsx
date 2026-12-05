import { ChevronRight, GitPullRequest } from "lucide-react";
import type { AgentTask } from "#/domain/agent-task";
import { fileChangeTotals } from "#/domain/diff-preview";
import type { FileChangeEntry, SessionItem } from "#/domain/session-item";
import {
	type ListedPullRequest,
	sidebarChatPrNeedFromPullRequest,
	sidebarChatPrNeedLabel,
} from "#/domain/sidebar-pr";
import { folderLabel } from "#/domain/local-setup-view";
import type { WorkspaceDesktop } from "#/domain/workspace-desktop";
import { AgentMarkdown } from "../sessions/agent-markdown";
import { TaskPanel } from "../sessions/task-panel";
import { TodoList } from "../sessions/todo-list";
import { VIEW_ICONS } from "./view-icons";
import { type ChatPlace, WhereItRunsCard } from "./where-it-runs-card";
import type { ToolsView } from "./workspace-inspector";

export function WorkspaceOverview({
	tasks,
	items,
	changes,
	pullRequests,
	repository,
	desktop,
	turnRunning = false,
	onOpen,
	onIntent,
	onComputer = false,
	place,
}: {
	/** Where a chat on a computer runs (the card at the top). */
	place?: ChatPlace;
	/** The chat runs on a computer: no cloud desktop or terminal. */
	onComputer?: boolean;
	/** The pointer or focus reached a view's card: it may open next. */
	onIntent?: (view: ToolsView) => void;
	tasks: readonly AgentTask[];
	items: readonly SessionItem[];
	changes: readonly FileChangeEntry[];
	pullRequests: readonly ListedPullRequest[];
	repository?: string;
	desktop: WorkspaceDesktop;
	/** The agent is working in this chat now: only then does an in-progress todo spin. */
	turnRunning?: boolean;
	onOpen: (view: ToolsView) => void;
}) {
	const plan = items.filter((item) => item.kind === "plan").at(-1);
	const todoPlan = items
		.filter((item) => item.kind === "plan" && item.todos !== undefined)
		.at(-1);
	const totals = fileChangeTotals(changes);
	const cards = [
		{
			view: "diff",
			title: "Diff",
			detail: `${changes.length} ${changes.length === 1 ? "file" : "files"} changed`,
			icon: VIEW_ICONS.diff,
		},
		{
			view: "files",
			title: "Files",
			// A chat on a computer browses that computer's folder, not the cloud repository.
			detail: onComputer
				? place?.folder
					? folderLabel(place.folder)
					: "Workspace files"
				: (repository ?? "Workspace files"),
			tip: onComputer ? (place?.folder ?? undefined) : undefined,
			icon: VIEW_ICONS.files,
		},
		{
			view: "desktop",
			title: "Desktop",
			detail:
				desktop.status === "stopped"
					? "Not running"
					: desktop.status === "running"
						? "Running"
						: desktop.status === "starting"
							? "Starting"
							: "Unavailable",
			icon: VIEW_ICONS.desktop,
		},
		{
			view: "terminal",
			title: "Terminal",
			// A chat on a computer opens a shell in its own folder.
			detail: onComputer ? "Shell in this folder" : "Workspace shell",
			icon: VIEW_ICONS.terminal,
		},
	] as const;
	// A chat on a computer has no cloud desktop; its Terminal is the desktop app's
	// (the same tab rule: hidden unless html[data-desktop]).
	const shownCards = onComputer
		? cards.filter((card) => card.view !== "desktop")
		: cards;
	return (
		<section className="workspace-overview" aria-label="Overview">
			{onComputer && place ? <WhereItRunsCard place={place} /> : null}
			{/* The pull request first: it stays in view however long the lists get. */}
			{pullRequests.length > 0 ? (
				<section className="overview-section">
					<h2>
						Pull requests <span>{pullRequests.length}</span>
					</h2>
					{pullRequests.map((pr) => (
						<button
							key={pr.number}
							type="button"
							className="overview-pr"
							onPointerEnter={() => onIntent?.("pr")}
							onFocus={() => onIntent?.("pr")}
							onClick={() => onOpen("pr")}
						>
							<GitPullRequest size={16} />
							<span>
								<strong>#{pr.number}</strong> {pr.head}
								<small>
									{sidebarChatPrNeedLabel(sidebarChatPrNeedFromPullRequest(pr))}
								</small>
							</span>
							<ChevronRight size={14} />
						</button>
					))}
				</section>
			) : null}
			{todoPlan?.kind === "plan" && todoPlan.todos?.length ? (
				<TodoList todos={todoPlan.todos} live={turnRunning} />
			) : null}
			{plan?.text && !todoPlan ? (
				<section className="overview-section">
					<h2>Plan</h2>
					<AgentMarkdown text={plan.text} />
				</section>
			) : null}
			{tasks.length ? <TaskPanel tasks={tasks} /> : null}
			<div className="overview-cards">
				{shownCards.map((card) => (
					<button
						key={card.view}
						className={
							onComputer && card.view === "terminal"
								? "overview-card inspector-tab-desktop-only"
								: "overview-card"
						}
						type="button"
						title={"tip" in card ? card.tip : undefined}
						onPointerEnter={() => onIntent?.(card.view)}
						onFocus={() => onIntent?.(card.view)}
						onClick={() => onOpen(card.view)}
					>
						<card.icon size={16} />
						<span>
							<strong>{card.title}</strong>
							<small>{card.detail}</small>
						</span>
						{card.view === "diff" &&
						(totals.additions > 0 || totals.deletions > 0) ? (
							<span className="overview-diff-counts">
								<span>+{totals.additions}</span>{" "}
								<span>−{totals.deletions}</span>
							</span>
						) : null}
						<ChevronRight size={14} />
					</button>
				))}
			</div>
		</section>
	);
}
