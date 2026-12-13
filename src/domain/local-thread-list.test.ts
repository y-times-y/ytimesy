import { describe, expect, it } from "vitest";
import { chatRunsHere } from "./chat-place-toggle";
import { type LocalChatListEntry, withLocalChats } from "./local-chat-reads";
import {
	folderDisplayName,
	folderGroupProject,
	historyNote,
	isFolderGroup,
	localThreadRows,
} from "./local-thread-list";

const entry = (
	id: string,
	folder: string,
	over: Partial<LocalChatListEntry> = {},
): LocalChatListEntry => ({
	id,
	title: `Chat ${id}`,
	folder,
	state: "idle",
	updatedAt: 9_999_999,
	itemsRev: 1,
	complete: true,
	...over,
});
const imported = (at: number, over: Partial<LocalChatListEntry> = {}) => ({
	imported: { from: "Claude Code", originalUpdatedAt: at },
	...over,
});

describe("a chat that moved to the cloud", () => {
	it("is not a local row any more: the server lists it (same id), and this copy is a snapshot", () => {
		const rows = localThreadRows([
			entry("a", "/w/x"),
			entry("moved", "/w/x", { movedToCloud: true }),
		]);
		expect(rows.map((row) => row.chat.id)).toEqual(["a"]);
	});
});

describe("the local thread list", () => {
	it("makes one thread row per chat that has no server record: its folder is its group", () => {
		const rows = localThreadRows([
			entry("a", "/w/x", imported(5000)),
			entry("b", "/w/y", imported(9000)),
		]);
		expect(rows.map((row) => row.chat.id).sort()).toEqual(["a", "b"]);
		const a = rows.find((row) => row.chat.id === "a");
		expect(a?.project.name).toBe("x");
		expect(isFolderGroup(a?.project as NonNullable<typeof a>["project"])).toBe(
			true,
		);
		// Dated by the session's own last activity, not by when it was brought in.
		expect(a?.chat.updatedAt).toBe(new Date(5000).toISOString());
		expect(a?.chat.turnStatus).toBe("completed");
	});

	it("an imported chat and one made here look the same: a chat on this computer", () => {
		const [fromImport, madeHere] = localThreadRows([
			entry("a", "/w/x", imported(1)),
			entry("b", "/w/x"),
		]);
		for (const row of [fromImport, madeHere]) {
			expect(row?.chat.executionPlace).toBe("device");
			expect(row?.chat.localOnly).toBe(true);
		}
		// Only the source differs, and only as a tag.
		expect(fromImport?.chat.sourceLabel).toBe("Claude Code");
		expect(madeHere?.chat).not.toHaveProperty("sourceLabel");
	});

	it("leaves out a chat that has its own record under a project, and one without a folder", () => {
		expect(
			localThreadRows([
				entry("a", "/w/x", { projectId: "p1" }),
				entry("b", ""),
				entry("c", "/w/x", { folder: undefined }),
			]),
		).toEqual([]);
	});

	it("shows the model a session named, and no model chip when it named none", () => {
		const [named, unnamed] = localThreadRows([
			entry("a", "/w/x", imported(1, { model: "claude-sonnet-4-5" })),
			entry("b", "/w/x", imported(1)),
		]);
		expect(named?.chat.listedModelId).toBe("claude-sonnet-4-5");
		expect(unnamed?.chat).not.toHaveProperty("listedModelId");
	});

	it("carries whether the history is still loading or could not be read", () => {
		const rows = localThreadRows([
			entry("a", "/w/x", {
				imported: { from: "Codex", originalUpdatedAt: 3, history: "pending" },
			}),
			entry("b", "/w/x", {
				imported: { from: "Codex", originalUpdatedAt: 2, history: "missing" },
			}),
			entry("c", "/w/x", imported(1)),
		]);
		expect(rows.map((row) => row.chat.history)).toEqual([
			"pending",
			"missing",
			undefined,
		]);
	});

	it("an untitled session still gets a name, and the branch is kept for search", () => {
		const [row] = localThreadRows([
			entry("a", "/w/x", imported(1, { title: "  ", branch: "feature/x" })),
		]);
		expect(row?.chat.title).toBe("Untitled session");
		expect(row?.chat.workingBranch).toBe("feature/x");
	});

	it("the same folder is one group with one stable id", () => {
		const rows = localThreadRows([
			entry("a", "/w/widgets", imported(1)),
			entry("b", "/w/widgets", imported(2)),
		]);
		expect(rows[0]?.project.id).toBe(rows[1]?.project.id);
		expect(rows[0]?.project.id).toBe(folderGroupProject("/w/widgets").id);
	});
});

describe("folder names and the history note", () => {
	it("names a folder by its last segment", () => {
		expect(folderDisplayName("/Users/me/code/widgets-api")).toBe("widgets-api");
		expect(folderDisplayName("C:\\work\\app\\")).toBe("app");
	});
	it("a row says its history is loading, or could not be read, and nothing once it is in", () => {
		expect(historyNote("pending")).toMatchObject({ kind: "loading" });
		expect(historyNote("missing")?.label).toContain("moved or deleted");
		expect(historyNote(undefined)).toBeNull();
	});

	it("carries the chat's turn, so a chat working here stays Working when another chat is open", () => {
		const [running] = localThreadRows([
			entry("a", "/work/app", { state: "running" }),
		]);
		expect(running?.chat.turnStatus).toBe("running");
		const [failed] = localThreadRows([
			entry("a", "/work/app", { state: "failed" }),
		]);
		expect(failed?.chat.turnStatus).toBe("failed");
		const [idle] = localThreadRows([
			entry("a", "/work/app", { state: "idle" }),
		]);
		expect(idle?.chat.turnStatus).toBe("completed");
		const [stopped] = localThreadRows([
			entry("a", "/work/app", { state: "interrupted" }),
		]);
		expect(stopped?.chat.turnStatus).toBe("completed");
	});
});

describe("the row's mark and the composer's toggle", () => {
	it("an imported session whose folder is a project of this computer (local-only mode): its project's row says computer, and so does its place, though the server answers Cloud", () => {
		// The store lists it under the folder's project; it carries no localOnly flag.
		const owner = entry(
			"imported",
			"/w/app",
			imported(1, { projectId: "local-0123456789abcdef" }),
		);
		const [row] = withLocalChats([], [owner], "local-0123456789abcdef");
		expect(row && "executionPlace" in row ? row.executionPlace : null).toBe(
			"device",
		);
		expect(chatRunsHere({ place: "cloud" }, owner, "dev-a")).toEqual({
			place: "device",
			deviceId: "dev-a",
			folder: "/w/app",
			localOnly: true,
		});
	});

	it("never disagree: every chat listed as a row on this computer has this computer as its place, whatever the server's default says", () => {
		const entries = [
			entry("imported", "/w/app", imported(1, { model: "claude-opus-5-5" })),
			entry("made-here", "/w/app"),
			entry("ran-local", "/w/app", { projectId: "p1", localOnly: true }),
			entry("listed", "/w/app", { projectId: "p1" }),
			entry("moved", "/w/app", { movedToCloud: true }),
		];
		const rows = localThreadRows(entries);
		expect(rows.map((row) => row.chat.id)).toEqual(["imported", "made-here"]);
		for (const row of rows) {
			expect(row.chat.executionPlace).toBe("device");
			const held = entries.find((e) => e.id === row.chat.id);
			// Paired, or not (yet): the place is this computer either way.
			for (const here of ["dev-a", null])
				expect(chatRunsHere({ place: "cloud" }, held, here).place).toBe(
					"device",
				);
		}
		// Not a row: the server's row is the place.
		for (const id of ["listed", "moved"])
			expect(
				chatRunsHere(
					{ place: "cloud" },
					entries.find((e) => e.id === id),
					"dev-a",
				).place,
			).toBe("cloud");
	});
});
