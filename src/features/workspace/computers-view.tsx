import { Laptop } from "lucide-react";

/**
 * The "Computers" section of the web sidebar for a local-only user (docs/
 * design/local-only-chats.md 3): each paired computer, online or not, with one
 * line on how it is (offline, reads off, how many chats). Its chats are the
 * sidebar's own thread rows, listed with every other thread
 * (use-computer-sidebar.ts), as the app on that computer lists them.
 */
export type ComputerRow = {
	readonly id: string;
	readonly title: string | null;
	readonly state: string;
	readonly updatedAt: number;
	/** The folder's name on that computer (never its path). */
	readonly group?: string;
	/** A project's Super agent: listed with the chats, never counted as one. */
	readonly role?: string;
};

export type ComputerListState =
	| { readonly status: "idle" }
	| { readonly status: "loading" }
	| { readonly status: "error"; readonly code: string }
	| {
			readonly status: "ok";
			readonly rows: readonly ComputerRow[];
			/** The computer listed more than was read. */
			readonly more?: boolean;
	  };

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
	const chats = list.rows.filter((row) => row.role !== "y2").length;
	if (!chats && !list.more) return "No chats yet";
	return `${chats}${list.more ? "+" : ""} chat${chats === 1 && !list.more ? "" : "s"}`;
}

export function ComputersView({
	computers,
}: {
	computers: readonly ComputerEntry[];
}) {
	if (!computers.length) return null;
	return (
		<section
			className="sidebar-computers sidebar-thread-group"
			aria-label="Computers"
		>
			<h4 className="sidebar-thread-group-title">Computers</h4>
			{computers.map((computer) => (
				<div
					key={computer.id}
					className="sidebar-computer"
					data-device-id={computer.id}
					data-online={computer.online ? "true" : "false"}
				>
					<div className="sidebar-computer-head">
						<Laptop size={12} strokeWidth={1.5} aria-hidden="true" />
						<span className="sidebar-computer-name">{computer.name}</span>
						<span className="sidebar-computer-status">
							{computerLine(computer)}
						</span>
					</div>
				</div>
			))}
		</section>
	);
}
