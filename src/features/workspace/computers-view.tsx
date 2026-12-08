import { Laptop } from "lucide-react";

/**
 * The "Computers" section of the web sidebar for a local-only user (docs/
 * design/local-only-chats.md 3): each paired computer, online or not, and the
 * chats it lists of itself, read live. A computer that is off shows its name
 * and "offline" and nothing of its chats; one with reads off says so.
 */
export type ComputerRow = {
	readonly id: string;
	readonly title: string | null;
	readonly state: string;
	readonly updatedAt: number;
	/** The folder's name on that computer (never its path). */
	readonly group?: string;
};

export type ComputerListState =
	| { readonly status: "idle" }
	| { readonly status: "loading" }
	| { readonly status: "error"; readonly code: string }
	| { readonly status: "ok"; readonly rows: readonly ComputerRow[] };

export type ComputerEntry = {
	readonly id: string;
	readonly name: string;
	readonly online: boolean;
	readonly remoteReads: boolean;
	readonly list: ComputerListState;
};

/** Short lines for what a computer's list cannot show (kept in step with web-live-source's messages). */
const REFUSALS: Record<string, string> = {
	"computer-off": "offline",
	"computer-gone": "No longer paired",
	"reads-off": "Reading is off on this computer",
	denied: "This computer did not allow this browser.",
	"rate-limited": "Too many requests. Try again in a moment.",
	unavailable: "Not available yet",
};

/** What the line under a computer's name says. */
export function computerLine(
	entry: Pick<ComputerEntry, "online" | "remoteReads" | "list">,
): string {
	if (!entry.online) return "offline";
	if (!entry.remoteReads) return "Reading is off on this computer";
	const { list } = entry;
	if (list.status === "error") return REFUSALS[list.code] ?? "Could not read";
	if (list.status === "idle" || list.status === "loading") return "Reading";
	if (!list.rows.length) return "No chats yet";
	return `${list.rows.length} chat${list.rows.length === 1 ? "" : "s"}`;
}

export function ComputersView({
	computers,
	selectedChatId,
	onOpen,
}: {
	computers: readonly ComputerEntry[];
	selectedChatId?: string | undefined;
	onOpen: (chatId: string, deviceId: string) => void;
}) {
	if (!computers.length) return null;
	return (
		<section
			className="sidebar-computers sidebar-thread-group"
			aria-label="Computers"
		>
			<h4 className="sidebar-thread-group-title">Computers</h4>
			{computers.map((computer) => {
				const rows =
					computer.online &&
					computer.remoteReads &&
					computer.list.status === "ok"
						? computer.list.rows
						: [];
				return (
					<div
						key={computer.id}
						className="sidebar-computer"
						data-online={computer.online ? "true" : "false"}
					>
						<div className="sidebar-computer-head">
							<Laptop size={12} strokeWidth={1.5} aria-hidden="true" />
							<span className="sidebar-computer-name">{computer.name}</span>
							<span className="sidebar-computer-status">
								{computerLine(computer)}
							</span>
						</div>
						{rows.length ? (
							<ul className="sidebar-chats sidebar-threads">
								{rows.map((row) => (
									<li
										key={row.id}
										className="sidebar-chat-row"
										data-selected={row.id === selectedChatId}
									>
										<button
											type="button"
											className="sidebar-chat"
											data-selected={row.id === selectedChatId}
											aria-current={
												row.id === selectedChatId ? "page" : undefined
											}
											onClick={() => onOpen(row.id, computer.id)}
										>
											<span className="sidebar-chat-lead" aria-hidden="true" />
											<span className="sidebar-chat-title">
												{row.title?.trim() || "Untitled chat"}
											</span>
											{row.group ? (
												<span className="sidebar-computer-group">
													{row.group}
												</span>
											) : null}
										</button>
									</li>
								))}
							</ul>
						) : null}
					</div>
				);
			})}
		</section>
	);
}
