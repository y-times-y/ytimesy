import { describe, expect, it } from "vitest";
import type { SessionScan } from "./agent-session-counts";
import type {
	AgentSessionRow,
	AgentSessionsAnswer,
} from "./agent-sessions-view";
import {
	escapeAction,
	failedLine,
	folderOpenAsProject,
	IDLE_IMPORT,
	IMPORT_DETAIL,
	importCardView,
	importedRowNote,
	importedRowsUnderProjects,
	progressLine,
	progressPercent,
	type SessionImportStatus,
} from "./session-import-view";

const row = (agent: AgentSessionRow["agent"], n: number): AgentSessionRow => ({
	agent,
	id: `${agent}-${n}`.padEnd(24, "0"),
	title: "t",
	folder: "/a",
	display: "~/a",
	branch: null,
	messages: 3,
	updatedAt: 1,
});
const ready = (
	claude: number,
	codex: number,
	truncated = false,
): SessionScan => {
	const answer: AgentSessionsAnswer = {
		sessions: [
			...Array.from({ length: claude }, (_, n) => row("claude", n)),
			...Array.from({ length: codex }, (_, n) => row("codex", n)),
		],
		problems: [],
		withoutFolder: 0,
		truncated,
	};
	return { kind: "ready", answer };
};
const status = (over: Partial<SessionImportStatus>): SessionImportStatus => ({
	...IDLE_IMPORT,
	...over,
});

describe("the import card", () => {
	it("found: total heading, split by count, Import", () => {
		expect(
			importCardView(ready(100, 28), status({ total: 128, pending: 128 })),
		).toEqual({
			kind: "found",
			heading: "128 sessions",
			rows: [
				{ agent: "claude", name: "Claude Code", label: "100" },
				{ agent: "codex", name: "Codex", label: "28" },
			],
			action: "Import",
		});
	});
	it("orders the split by count and hides agents with none", () => {
		const view = importCardView(
			ready(2, 9),
			status({ total: 11, pending: 11 }),
		);
		expect(view).toMatchObject({
			rows: [
				{ agent: "codex", label: "9" },
				{ agent: "claude", label: "2" },
			],
		});
		expect(view.kind === "found" && view.rows).toHaveLength(2);
	});
	it("says 300+ when the list was cut", () => {
		const view = importCardView(
			ready(250, 50, true),
			status({ total: 300, pending: 300 }),
		);
		expect(view).toMatchObject({ heading: "300+ sessions" });
	});
	it("one session reads in the singular", () => {
		expect(importCardView(ready(1, 0), status({ pending: 1 }))).toMatchObject({
			heading: "1 session",
		});
	});
	it("Esc: Skip in setup, close elsewhere, nothing while importing", () => {
		expect(escapeAction("found", true)).toBe("skip");
		expect(escapeAction("done", false)).toBe("close");
		expect(escapeAction("importing", true)).toBe("none");
	});
	it("scanning, none, error and off", () => {
		expect(importCardView({ kind: "scanning" }, IDLE_IMPORT)).toEqual({
			kind: "scanning",
		});
		expect(importCardView({ kind: "error" }, IDLE_IMPORT)).toEqual({
			kind: "error",
		});
		expect(importCardView(ready(0, 0), IDLE_IMPORT)).toEqual({ kind: "none" });
		expect(importCardView({ kind: "off" }, IDLE_IMPORT)).toEqual({
			kind: "off",
		});
	});
	it("importing: one quiet progress line, and the skipped count", () => {
		const view = importCardView(
			ready(100, 28),
			status({ phase: "running", done: 40, runTotal: 128, failed: 2 }),
		);
		expect(view).toMatchObject({
			kind: "importing",
			line: "Imported 40 of 128",
			failedLine: "2 could not be imported",
		});
	});
	it("done: Imported N sessions, no button until new ones appear", () => {
		expect(
			importCardView(ready(100, 28), status({ total: 128, imported: 128 })),
		).toMatchObject({
			kind: "done",
			heading: "Imported 128 sessions",
			action: null,
			failedLine: null,
		});
		expect(
			importCardView(
				ready(100, 32),
				status({ total: 132, imported: 128, pending: 4 }),
			),
		).toMatchObject({ action: "Import new (4)" });
	});
	it("the import keeps showing while the scan is still reading again", () => {
		expect(
			importCardView(
				{ kind: "scanning" },
				status({ phase: "running", done: 0, runTotal: 5 }),
			),
		).toMatchObject({ kind: "importing" });
	});
	it("off wins even mid-run", () => {
		expect(
			importCardView({ kind: "off" }, status({ phase: "running" })),
		).toEqual({ kind: "off" });
	});
	it("helper lines", () => {
		expect(failedLine(0)).toBeNull();
		expect(failedLine(1)).toBe("1 could not be imported");
		expect(progressLine(status({ done: 128, runTotal: 128 }))).toBe(
			"Imported 128 of 128",
		);
	});
	it("while the list fills the line counts chats listed; after, the histories still loading", () => {
		expect(
			progressLine(
				status({ total: 300, done: 41, runTotal: 300, loading: 41 }),
			),
		).toBe("Imported 41 of 300");
		expect(
			progressLine(
				status({ total: 300, done: 300, runTotal: 300, loading: 180 }),
			),
		).toBe("Loading history 120 of 300");
		// A run that lists nothing new (only histories left) is a loading line from the start.
		expect(
			progressLine(status({ total: 300, done: 0, runTotal: 0, loading: 300 })),
		).toBe("Loading history 0 of 300");
	});
	it("the bar follows the chats listed, then the histories in", () => {
		expect(
			progressPercent(
				status({ total: 300, done: 75, runTotal: 300, loading: 75 }),
			),
		).toBe(25);
		expect(
			progressPercent(
				status({ total: 300, done: 300, runTotal: 300, loading: 150 }),
			),
		).toBe(50);
		expect(progressPercent(IDLE_IMPORT)).toBe(0);
	});
	it("a row says its history is loading, or could not be read, and nothing once it is in", () => {
		expect(importedRowNote("pending")).toMatchObject({ kind: "loading" });
		expect(importedRowNote("missing")?.label).toContain("moved or deleted");
		expect(importedRowNote(undefined)).toBeNull();
	});
	it("the detail says each history is read from its original file as it loads", () => {
		expect(IMPORT_DETAIL).toContain("Nothing is uploaded.");
		expect(IMPORT_DETAIL).toContain("original");
	});
});

import type { LocalChatListEntry } from "./local-chat-reads";
import {
	folderDisplayName,
	importedChatGroups,
	importedFolderProject,
	importedSidebarChat,
	importedThreadRows,
	withoutImported,
} from "./session-import-view";

const chat = (
	id: string,
	folder: string,
	at: number,
	over: Partial<LocalChatListEntry> = {},
): LocalChatListEntry => ({
	id,
	title: `Chat ${id}`,
	folder,
	state: "idle",
	updatedAt: 9_999_999,
	itemsRev: 1,
	complete: true,
	imported: { from: "Claude Code", originalUpdatedAt: at },
	...over,
});

describe("imported chats in the sidebar", () => {
	it("carries whether a chat's history is still loading or could not be read", () => {
		const groups = importedChatGroups([
			chat("a", "/w/x", 30, {
				imported: {
					from: "Codex",
					originalUpdatedAt: 30,
					history: "pending",
				},
			}),
			chat("b", "/w/x", 20, {
				imported: {
					from: "Codex",
					originalUpdatedAt: 20,
					history: "missing",
				},
			}),
			chat("c", "/w/x", 10),
		]);
		expect(groups[0]?.chats.map((c) => c.history)).toEqual([
			"pending",
			"missing",
			undefined,
		]);
	});
	it("names a folder by its last segment", () => {
		expect(folderDisplayName("/Users/me/code/widgets-api")).toBe("widgets-api");
		expect(folderDisplayName("C:\\work\\app\\")).toBe("app");
	});
	it("groups by folder, newest activity first, ordered by the session's own time", () => {
		const groups = importedChatGroups([
			chat("a", "/w/old", 10),
			chat("b", "/w/new", 50),
			chat("c", "/w/new", 70),
		]);
		expect(groups.map((g) => g.name)).toEqual(["new", "old"]);
		expect(groups[0]?.chats.map((c) => c.id)).toEqual(["c", "b"]);
	});
	it("collapses a folder with more than five sessions", () => {
		const many = Array.from({ length: 6 }, (_, n) =>
			chat(`m${n}`, "/w/big", n),
		);
		const few = Array.from({ length: 5 }, (_, n) => chat(`f${n}`, "/w/few", n));
		const groups = importedChatGroups([...many, ...few]);
		expect(groups.find((g) => g.name === "big")?.collapsed).toBe(true);
		expect(groups.find((g) => g.name === "few")?.collapsed).toBe(false);
	});
	it("ignores ordinary chats and ones without a folder", () => {
		expect(
			importedChatGroups([
				chat("a", "/w/x", 1, { imported: undefined }),
				chat("b", "", 1),
			]),
		).toEqual([]);
	});
	it("a chat that has its own record on the server is a regular chat: it leaves the imported group and counts as recent", () => {
		const adopted = chat("a", "/w/x", 1, { projectId: "p-folder" });
		expect(importedChatGroups([adopted])).toEqual([]);
		expect(withoutImported([adopted]).map((c) => c.id)).toEqual(["a"]);
	});
	it("keeps imported chats out of lists of real recent chats", () => {
		expect(
			withoutImported([
				chat("a", "/w/x", 1),
				chat("b", "/w/x", 1, { imported: undefined }),
			]).map((c) => c.id),
		).toEqual(["b"]);
	});
});

describe("imported chats as the sidebar's own rows", () => {
	it("is a plain thread: its title, the session's own time, no turn state", () => {
		const group = importedChatGroups([
			chat("a", "/w/x", 1_700_000_000_000),
		])[0] as ReturnType<typeof importedChatGroups>[number];
		const row = group.chats[0] as (typeof group.chats)[number];
		expect(importedSidebarChat(row)).toEqual({
			id: "a",
			title: "Chat a",
			updatedAt: new Date(1_700_000_000_000).toISOString(),
			createdAt: new Date(1_700_000_000_000).toISOString(),
		});
	});
	it("the folder is the project: its name, a stable id per folder", () => {
		const [group] = importedChatGroups([chat("a", "/w/widgets", 1)]);
		const project = importedFolderProject(group as NonNullable<typeof group>);
		expect(project.name).toBe("widgets");
		expect(project.id).toBe("imported:/w/widgets");
	});
});

describe("importedThreadRows", () => {
	it("makes one ordinary thread row per chat: its folder is the project, dated by the original activity", () => {
		const rows = importedThreadRows(
			importedChatGroups([chat("a", "/w/x", 5000), chat("b", "/w/y", 9000)]),
		);
		expect(rows.map((row) => row.chat.id).sort()).toEqual(["a", "b"]);
		const a = rows.find((row) => row.chat.id === "a");
		expect(a?.project.id).toBe("imported:/w/x");
		expect(a?.chat.updatedAt).toBe(new Date(5000).toISOString());
		expect(a?.chat.turnStatus).toBeUndefined();
		expect(a?.imported.from).toBe("Claude Code");
	});
});

describe("an imported folder that became a project", () => {
	const group = (folder: string, name: string) => ({
		folder,
		name,
		collapsed: false,
		latestAt: 1,
		chats: [
			{
				id: `${name}-1`,
				title: "Fix",
				from: "Claude Code",
				originalUpdatedAt: 1,
			},
		],
	});
	const real = {
		id: "proj-1",
		name: "app",
		repositoryId: 0,
		installationId: 0,
		fullName: "app",
		branch: "",
		localFolderId: "folder:abc",
	};

	it("lists its imported threads under that project, not under a folder label", () => {
		const rows = importedThreadRows([group("/work/app", "app")]);
		expect(rows[0]?.project.id).toBe("imported:/work/app");
		const moved = importedRowsUnderProjects(rows, { "/work/app": "proj-1" }, [
			real,
		]);
		expect(moved[0]?.project).toBe(real);
		expect(moved[0]?.chat.id).toBe("app-1");
		// Same length: nothing duplicated, nothing dropped.
		expect(moved).toHaveLength(rows.length);
	});

	it("leaves a folder alone when its project is not in the list (archived, or another account)", () => {
		const rows = importedThreadRows([group("/work/app", "app")]);
		expect(
			importedRowsUnderProjects(rows, { "/work/app": "gone" }, [real]),
		).toEqual(rows);
		expect(importedRowsUnderProjects(rows, {}, [real])).toEqual(rows);
	});

	it("offers Open as project only for a folder label with no project yet", () => {
		const label = importedFolderProject(group("/work/app", "app"));
		expect(folderOpenAsProject(label, {}, [real])).toBe("/work/app");
		expect(folderOpenAsProject(label, { "/work/app": "proj-1" }, [real])).toBe(
			null,
		);
		expect(folderOpenAsProject(real, {}, [real])).toBeNull();
	});
});
