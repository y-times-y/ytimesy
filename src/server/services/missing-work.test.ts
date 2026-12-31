import { expect, it, vi } from "vitest";
import { WorkspaceId } from "#/domain/ids";
import {
	type MissingWork,
	missingAfterRestore,
	missingWorkNote,
	missingWorkNotice,
	NOTHING_SAVED,
	recordMissingWork,
	untoldMissingWork,
} from "./missing-work";

function machine() {
	const files = new Map<string, string>();
	return {
		vm: WorkspaceId("vm-new"),
		machines: {
			writeTextFile: async (_vm: WorkspaceId, path: string, text: string) => {
				files.set(path, text);
			},
			readTextFile: async (_vm: WorkspaceId, path: string) =>
				files.get(path) ?? null,
		},
	};
}

const partial: MissingWork = {
	saved: "all-but-named-files",
	files: Array.from({ length: 12 }, (_, index) => ({
		name: `data/${index}.bin`,
		bytes: 3_000_000_000,
	})),
	more: 5,
};

it("is told until the transcript says it, then never again", async () => {
	const workspace = machine();
	expect(await untoldMissingWork(workspace, () => false)).toBeNull();
	await recordMissingWork(workspace.machines, workspace.vm, partial);
	const first = await untoldMissingWork(workspace, () => false);
	expect(first?.missing).toEqual(partial);
	expect(await untoldMissingWork(workspace, () => false)).toEqual(first);
	expect(
		await untoldMissingWork(workspace, (id) => id === first?.id),
	).toBeNull();
});

it("never fails the turn when the record cannot be read", async () => {
	const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	const workspace = machine();
	workspace.machines.readTextFile = async () => "{not json";
	expect(await untoldMissingWork(workspace, () => false)).toBeNull();
	warn.mockRestore();
});

it("nothing is missing when the copy left nothing out", () => {
	expect(missingAfterRestore({ complete: false })).toBeUndefined();
});

it("names the files: a few to the person, all to the agent, and always how many more", () => {
	const notice = missingWorkNotice(partial);
	expect(notice).toContain("data/0.bin (3.0 GB)");
	expect(notice).not.toContain("data/10.bin");
	expect(notice).toContain("and 7 more");
	expect(missingWorkNote(partial)).toContain("data/11.bin (3.0 GB) and 5 more");
	expect(missingWorkNotice(NOTHING_SAVED)).toContain("not pushed are missing");
});

it("a file name cannot break the notice's line", () => {
	expect(
		missingWorkNotice({
			...partial,
			files: [{ name: "a\nb", bytes: 1 }],
			more: 0,
		}),
	).toContain("missing: a?b (1 kB).");
});
