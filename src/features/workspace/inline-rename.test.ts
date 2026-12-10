import { expect, it } from "vitest";
import {
	beginRename,
	editRename,
	finishRename,
	type RenameState,
} from "./inline-rename";

it("starts on the chat's current title", () => {
	expect(beginRename("c1", "Fix login")).toEqual({
		id: "c1",
		original: "Fix login",
		draft: "Fix login",
	});
});

it("Enter saves the trimmed new title and closes the editor", () => {
	const state = editRename(beginRename("c1", "Fix login"), "  Better  name ");
	expect(finishRename(state, "save")).toEqual({
		next: null,
		save: { id: "c1", title: "Better name" },
	});
});

it("Escape cancels and saves nothing", () => {
	const state = editRename(beginRename("c1", "Fix login"), "Other");
	expect(finishRename(state, "cancel")).toEqual({ next: null, save: null });
});

it("an empty or unchanged title keeps the old one", () => {
	const empty = editRename(beginRename("c1", "Fix login"), "   ");
	expect(finishRename(empty, "save")).toEqual({ next: null, save: null });
	const same = editRename(beginRename("c1", "Fix login"), " Fix  login ");
	expect(finishRename(same, "save")).toEqual({ next: null, save: null });
});

it("does nothing when no editor is open", () => {
	const none: RenameState = null;
	expect(editRename(none, "x")).toBeNull();
	expect(finishRename(none, "save")).toEqual({ next: null, save: null });
});
