import { Search, X } from "lucide-react";
import {
	type KeyboardEvent as ReactKeyboardEvent,
	type RefObject,
	useEffect,
	useRef,
	useState,
} from "react";

/** Keystrokes settle this long before the list filters. */
export const SIDEBAR_SEARCH_DEBOUNCE_MS = 100;

export const SIDEBAR_SEARCH_INPUT_ID = "sidebar-search-input";

/** What a key does in the field: null leaves it to typing. */
export function searchKeyAction(
	key: string,
	text: string,
	composing = false,
): "down" | "up" | "open" | "clear" | "close" | null {
	if (composing) return null;
	if (key === "ArrowDown") return "down";
	if (key === "ArrowUp") return "up";
	if (key === "Enter") return "open";
	if (key === "Escape") return text ? "clear" : "close";
	return null;
}

/**
 * The Threads search field. The typed text lives HERE, so a keystroke
 * re-renders only this small component; the sidebar hears the query once it
 * settles (SIDEBAR_SEARCH_DEBOUNCE_MS), and at once when it is emptied.
 * Up and Down move through the results, Enter opens the active one, Escape
 * empties the field and then closes it. No native search control: the clear
 * button is ours.
 */
export function SidebarSearchField({
	inputRef,
	onQuery,
	onMove,
	onOpenActive,
	onClose,
	activeDescendant,
	resultsId,
	status,
}: {
	readonly inputRef: RefObject<HTMLInputElement | null>;
	/** The settled query: "" when empty. */
	readonly onQuery: (query: string) => void;
	readonly onMove: (step: 1 | -1) => void;
	readonly onOpenActive: () => void;
	/** Escape on an empty field. */
	readonly onClose: () => void;
	/** The DOM id of the active result's button. */
	readonly activeDescendant?: string;
	/** The id of the list the results are in. */
	readonly resultsId: string;
	/** A short line read out politely when the results change. */
	readonly status: string;
}) {
	const [text, setText] = useState("");
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const latest = useRef(onQuery);
	latest.current = onQuery;
	useEffect(
		() => () => {
			if (timer.current) clearTimeout(timer.current);
		},
		[],
	);

	function change(next: string) {
		setText(next);
		if (timer.current) clearTimeout(timer.current);
		if (!next.trim()) {
			latest.current("");
			return;
		}
		timer.current = setTimeout(
			() => latest.current(next),
			SIDEBAR_SEARCH_DEBOUNCE_MS,
		);
	}

	function onKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
		const action = searchKeyAction(
			event.key,
			text,
			event.nativeEvent.isComposing,
		);
		if (!action) return;
		event.preventDefault();
		if (action === "clear" || action === "close") event.stopPropagation();
		// A pending query reaches the list before the key acts on it.
		if (timer.current && action !== "clear" && action !== "close") {
			clearTimeout(timer.current);
			timer.current = null;
			latest.current(text);
		}
		if (action === "down") onMove(1);
		else if (action === "up") onMove(-1);
		// The list renders the settled query first; open the top result after it.
		else if (action === "open") requestAnimationFrame(onOpenActive);
		else if (action === "clear") change("");
		else onClose();
	}

	return (
		<div className="sidebar-search" role="search" aria-label="Search chats">
			<Search
				className="sidebar-search-icon"
				size={14}
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<input
				ref={inputRef}
				id={SIDEBAR_SEARCH_INPUT_ID}
				className="sidebar-search-input"
				type="text"
				aria-label="Search chats"
				placeholder="Search chats"
				autoComplete="off"
				autoCorrect="off"
				spellCheck={false}
				enterKeyHint="search"
				value={text}
				aria-controls={resultsId}
				aria-activedescendant={text.trim() ? activeDescendant : undefined}
				onChange={(event) => change(event.target.value)}
				onKeyDown={onKeyDown}
			/>
			{text ? (
				<button
					type="button"
					className="sidebar-search-clear"
					aria-label="Clear search"
					title="Clear"
					onClick={() => {
						change("");
						inputRef.current?.focus();
					}}
				>
					<X size={14} strokeWidth={1.5} />
				</button>
			) : null}
			<span className="sr-only" role="status" aria-live="polite">
				{status}
			</span>
		</div>
	);
}
