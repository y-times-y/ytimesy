import { useCallback, useRef, useState } from "react";
import { normalizeChatTitle } from "#/domain/chat-title";

/** The sidebar row being renamed: its chat, the title it had and what is typed. */
export type RenameState = {
	readonly id: string;
	readonly original: string;
	readonly draft: string;
} | null;

export function beginRename(id: string, title: string): RenameState {
	return { id, original: title, draft: title };
}

export function editRename(state: RenameState, draft: string): RenameState {
	return state ? { ...state, draft } : null;
}

/**
 * Enter saves, Escape (or leaving with nothing new) cancels. An empty title,
 * or one equal to the old, saves nothing: the old title stays.
 */
export function finishRename(
	state: RenameState,
	how: "save" | "cancel",
): { next: null; save: { id: string; title: string } | null } {
	if (!state || how === "cancel") return { next: null, save: null };
	const title = normalizeChatTitle(state.draft);
	const old = normalizeChatTitle(state.original);
	return {
		next: null,
		save: title && title !== old ? { id: state.id, title } : null,
	};
}

/** The row editor's state for the sidebar; `onSave` gets only a real change. */
export function useInlineRename(
	onSave: (chatId: string, title: string) => void,
) {
	const [state, setState] = useState<RenameState>(null);
	// Enter then blur must save once: the latest state is read from a ref.
	const latest = useRef<RenameState>(null);
	const set = useCallback((next: RenameState) => {
		latest.current = next;
		setState(next);
	}, []);
	const start = useCallback(
		(id: string, title: string) => set(beginRename(id, title)),
		[set],
	);
	const change = useCallback(
		(draft: string) => set(editRename(latest.current, draft)),
		[set],
	);
	const finish = useCallback(
		(how: "save" | "cancel") => {
			const out = finishRename(latest.current, how);
			set(out.next);
			if (out.save) onSave(out.save.id, out.save.title);
		},
		[onSave, set],
	);
	return { state, start, change, finish };
}
