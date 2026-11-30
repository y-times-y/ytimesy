import { expect, it } from "vitest";
import { carriesFiles, droppedFiles } from "./dropped-files";

const transfer = (files: File[], kinds: string[]) =>
	({
		files,
		items: kinds.map((kind) => ({ kind })),
	}) as unknown as DataTransfer;

it("accepts a drag of files and attaches only the dropped files", () => {
	const file = new File(["x"], "notes.md");
	expect(carriesFiles(transfer([], ["file"]))).toBe(true);
	expect(carriesFiles(transfer([], ["string"]))).toBe(false);
	expect(carriesFiles(null)).toBe(false);
	expect(droppedFiles(transfer([file], ["file"]))).toEqual([file]);
	// Text or a link dropped: nothing to attach (the textarea takes it).
	expect(droppedFiles(transfer([], ["string"]))).toEqual([]);
});
