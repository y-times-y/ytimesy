import {
	AppWindow,
	BookMarked,
	CircleDot,
	FolderTree,
	GitCompare,
	GitPullRequest,
	type LucideIcon,
	MessagesSquare,
	Monitor,
	SquareTerminal,
} from "lucide-react";

/**
 * One icon per right-sidebar view, shared by its tab, the + menu, the
 * Overview cards and the slash commands that open it.
 */
export const VIEW_ICONS = {
	files: FolderTree,
	diff: GitCompare,
	pr: GitPullRequest,
	issues: CircleDot,
	terminal: SquareTerminal,
	desktop: Monitor,
	memory: BookMarked,
	side: MessagesSquare,
	canvas: AppWindow,
	// The built-in browser is offered only where the cloud Desktop is not (chats on a computer): same screen icon, and no icon the first load lacks.
	browser: Monitor,
} as const satisfies Record<string, LucideIcon>;
