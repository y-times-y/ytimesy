import { MemoryGraphPage } from "./memory-graph-page";
import { MemoryInspector, type MemoryViewProject } from "./memory-inspector";
import { type MemoryView, saveMemoryView } from "./memory-page";
import { localMemoryBridge, useMemorySource } from "./memory-source";
import "./memory-inspector.css";

/**
 * The Memory page itself, fetched when the page first opens (its code is not
 * part of the first load; `./memory-page` keeps the light helpers).
 */
const VIEWS: readonly { value: MemoryView; label: string; hint: string }[] = [
	{
		value: "blocks",
		label: "Blocks",
		hint: "One block per folder, newest first",
	},
	{
		value: "files",
		label: "Files",
		hint: "The memory repo's folders and files, with history",
	},
];

/**
 * The one full-page Memory view from the left sidebar: Blocks by default
 * (one block of squares per folder: Personal, then each project), the
 * repo's folder tree with per-file history one switch away. Both lay out
 * from the data alone, so the first render is the final one.
 */
export function MemoryPage({
	view,
	onViewChange,
	onOpenChat,
	projects,
	focus,
}: {
	view: MemoryView;
	onViewChange: (view: MemoryView) => void;
	onOpenChat: (chatId: string) => boolean;
	projects?: readonly MemoryViewProject[];
	/** A memory file to show first, when a chat's memory marker opened this page. */
	focus?: { path: string };
}) {
	const [source, setSource] = useMemorySource();
	const hasLocal = Boolean(localMemoryBridge());
	return (
		<section
			className="memory-page"
			data-view={view}
			data-source={source}
			aria-label="Memory"
		>
			<header className="memory-page-header">
				<div className="memory-page-title">
					<h1>Memory</h1>
					<p>
						{hasLocal
							? source === "local"
								? "On this computer: what chats here remember."
								: "In the cloud: what cloud chats remember."
							: "What the agent remembers across chats."}
					</p>
				</div>
				{hasLocal ? (
					<fieldset className="memory-page-views" aria-label="Memory source">
						<button
							type="button"
							title="Notes for chats on this computer, kept as files here"
							aria-pressed={source === "local"}
							onClick={() => setSource("local")}
						>
							This computer
						</button>
						<button
							type="button"
							title="Notes for chats in the cloud"
							aria-pressed={source === "cloud"}
							onClick={() => setSource("cloud")}
						>
							Cloud
						</button>
					</fieldset>
				) : null}
				<fieldset className="memory-page-views" aria-label="View">
					{VIEWS.map((option) => (
						<button
							key={option.value}
							type="button"
							title={option.hint}
							aria-pressed={view === option.value}
							onClick={() => {
								saveMemoryView(option.value);
								onViewChange(option.value);
							}}
						>
							{option.label}
						</button>
					))}
				</fieldset>
			</header>
			{view === "blocks" ? (
				<MemoryGraphPage active projects={projects} onOpenChat={onOpenChat} />
			) : (
				<MemoryInspector
					active
					layout="page"
					arrangement="tree"
					focus={focus}
					projects={projects}
					onOpenChat={onOpenChat}
				/>
			)}
		</section>
	);
}
