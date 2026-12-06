import { describe, expect, it } from "vitest";
import type { SessionScan } from "./agent-session-counts";
import type {
	AgentSessionRow,
	AgentSessionsAnswer,
} from "./agent-sessions-view";
import {
	escapeAction,
	failedLine,
	IDLE_IMPORT,
	importCardView,
	progressLine,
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
			line: "Importing 41 of 128",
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
			"Importing 128 of 128",
		);
	});
});

import type { LocalChatListEntry } from "./local-chat-reads";
import {
	folderDisplayName,
	importedChatGroups,
	importedFolderProject,
	importedSidebarChat,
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
	it("names a folder by its last segment", () => {
		expect(folderDisplayName("/Users/me/code/widgets-api")).toBe("widgets-api");
		expect(folderDisplayName("C:\\work\\app\\")).toBe("app");
	});
	it("groups by folder, newest activity first, ordered by the session's own time", () => {
		const groups = importedChatGroups(
			[
				chat("a", "/w/old", 10),
				chat("b", "/w/new", 50),
				chat("c", "/w/new", 70),
			],
			["/w/new", "/w/old"],
		);
		expect(groups.map((g) => g.name)).toEqual(["new", "old"]);
		expect(groups[0]?.chats.map((c) => c.id)).toEqual(["c", "b"]);
	});
	it("collapses a folder with more than five sessions", () => {
		const many = Array.from({ length: 6 }, (_, n) =>
			chat(`m${n}`, "/w/big", n),
		);
		const few = Array.from({ length: 5 }, (_, n) => chat(`f${n}`, "/w/few", n));
		const groups = importedChatGroups([...many, ...few], ["/w/big", "/w/few"]);
		expect(groups.find((g) => g.name === "big")?.collapsed).toBe(true);
		expect(groups.find((g) => g.name === "few")?.collapsed).toBe(false);
	});
	it("a folder that is not added yet says so instead of breaking", () => {
		const groups = importedChatGroups([chat("a", "/w/x", 1)], []);
		expect(groups[0]?.chats[0]?.needsFolder).toBe(true);
	});
	it("ignores ordinary chats and ones without a folder", () => {
		expect(
			importedChatGroups(
				[chat("a", "/w/x", 1, { imported: undefined }), chat("b", "", 1)],
				[],
			),
		).toEqual([]);
	});
	it("a chat that has its own record on the server is a regular chat: it leaves the imported group and counts as recent", () => {
		const adopted = chat("a", "/w/x", 1, { projectId: "p-folder" });
		expect(importedChatGroups([adopted], ["/w/x"])).toEqual([]);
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
		const group = importedChatGroups(
			[chat("a", "/w/x", 1_700_000_000_000)],
			["/w/x"],
		)[0] as ReturnType<typeof importedChatGroups>[number];
		const row = group.chats[0] as (typeof group.chats)[number];
		expect(importedSidebarChat(row)).toEqual({
			id: "a",
			title: "Chat a",
			updatedAt: new Date(1_700_000_000_000).toISOString(),
		});
	});
	it("the folder is the project: its name, a stable id per folder", () => {
		const [group] = importedChatGroups([chat("a", "/w/widgets", 1)], []);
		const project = importedFolderProject(group as NonNullable<typeof group>);
		expect(project.name).toBe("widgets");
		expect(project.id).toBe("imported:/w/widgets");
	});
});
