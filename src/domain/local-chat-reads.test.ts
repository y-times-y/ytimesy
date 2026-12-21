import { describe, expect, it } from "vitest";
import {
	chatKnownHere,
	isNeutralChatTitle,
	type LocalChatListEntry,
	localChatHeldWhole,
	localNamedChatIds,
	withLocalChats,
	withLocalChatTitles,
	withLocalRunning,
} from "./local-chat-reads";

const chats = [
	{ id: "a", title: "Chat on Het.local" },
	{ id: "b", title: "Fix the login" },
	{ id: "c", title: "New session" },
	{ id: "d", title: "" },
];

it("names a neutral title", () => {
	for (const title of ["", "New session", "Chat on Het.local", " "])
		expect(isNeutralChatTitle(title), title).toBe(true);
	for (const title of ["Fix the login", "Chat about it"])
		expect(isNeutralChatTitle(title), title).toBe(false);
});

it("shows the computer's title only where the server holds a neutral label", () => {
	const titles = new Map([
		["a", "Add dark mode"],
		["b", "Something else"],
		["c", "Refactor router"],
	]);
	expect(withLocalChatTitles(chats, titles).map((chat) => chat.title)).toEqual([
		"Add dark mode",
		"Fix the login",
		"Refactor router",
		"",
	]);
});

const entry = (
	id: string,
	extra: Partial<LocalChatListEntry> = {},
): LocalChatListEntry => ({
	id,
	title: `title ${id}`,
	state: "idle",
	updatedAt: Date.parse("2026-12-03T10:00:00Z"),
	itemsRev: 3,
	complete: true,
	projectId: "p1",
	...extra,
});

it("lists this computer's chats of a project where the server's list lacks them", () => {
	const server = [{ id: "a", title: "From the server" }];
	const entries = [
		entry("a", { title: "local a" }),
		entry("b"),
		entry("c", { projectId: "p2" }),
		entry("d", { complete: false }),
		entry("e", { projectId: undefined }),
		entry("f", { state: "running", title: null }),
	];
	const merged = withLocalChats(server, entries, "p1");
	// The server's row wins; local chats of this project are added, newest first.
	expect(merged.map((chat) => chat.id)).toEqual(["a", "b", "f"]);
	expect(merged[0]).toBe(server[0]);
	expect(merged[1]).toMatchObject({
		id: "b",
		title: "title b",
		turnStatus: "completed",
		updatedAt: "2026-12-03T10:00:00.000Z",
	});
	expect(merged[2]).toMatchObject({ title: "New chat", turnStatus: "running" });
});

it("returns the same list when the computer has nothing to add", () => {
	const server = [{ id: "a", title: "x" }];
	expect(withLocalChats(server, null, "p1")).toBe(server);
	expect(withLocalChats(server, [entry("a")], "p1")).toBe(server);
	expect(withLocalChats(server, [entry("z", { projectId: "p2" })], "p1")).toBe(
		server,
	);
});

it("returns the same list when nothing changes", () => {
	expect(withLocalChatTitles(chats, null)).toBe(chats);
	expect(withLocalChatTitles(chats, new Map())).toBe(chats);
	expect(withLocalChatTitles(chats, new Map([["b", "x"]]))).toBe(chats);
});

it("says a chat is held here only when the list has it whole", () => {
	const entry = (id: string, complete: boolean): LocalChatListEntry => ({
		id,
		title: null,
		state: "idle",
		updatedAt: 1,
		itemsRev: 1,
		complete,
	});
	expect(localChatHeldWhole([entry("a", true)], "a")).toBe(true);
	expect(localChatHeldWhole([entry("a", false)], "a")).toBe(false);
	expect(localChatHeldWhole([entry("a", true)], "b")).toBe(false);
	expect(localChatHeldWhole(null, "a")).toBe(false);
});

it("a chat the page was opened on by its address is known when the server lists it or this computer holds it", () => {
	const entry = (id: string): LocalChatListEntry => ({
		id,
		title: "Imported session",
		state: "idle",
		updatedAt: 1,
		itemsRev: 1,
		complete: true,
		imported: { from: "Claude Code", originalUpdatedAt: 1 },
	});
	// An imported session has no server record until it is continued: only the computer's list names it.
	expect(chatKnownHere("imp", [{ id: "srv" }], [entry("imp")])).toBe(true);
	expect(chatKnownHere("srv", [{ id: "srv" }], [])).toBe(true);
	expect(chatKnownHere("nope", [{ id: "srv" }], [entry("imp")])).toBe(false);
	expect(chatKnownHere("imp", undefined, undefined)).toBe(false);
	// In a browser, a chat on one of the person's computers is named by that computer's live list.
	expect(chatKnownHere("mac", [], null, [{ id: "mac" }])).toBe(true);
	expect(chatKnownHere("other", [], null, [{ id: "mac" }])).toBe(false);
});

it("shows a title the person gave over the server's, even a real one", () => {
	const titles = new Map([
		["b", "My name"],
		["c", "Auto name"],
	]);
	const out = withLocalChatTitles(chats, titles, new Set(["b"]));
	expect(out.map((chat) => chat.title)).toEqual([
		"Chat on Het.local",
		"My name",
		"Auto name",
		"",
	]);
});

it("lists the chats the person named", () => {
	expect(localNamedChatIds([entry("a", { named: true }), entry("b")])).toEqual(
		new Set(["a"]),
	);
	expect(localNamedChatIds(null).size).toBe(0);
});

describe("withLocalRunning: a chat the store runs is working in the list the server wrote", () => {
	const entry = (id: string, state: string, complete = true) =>
		({ id, state, complete, updatedAt: 1, itemsRev: 1 }) as never;
	it("lists a chat the server calls idle as running while the store runs it", () => {
		const server = [
			{ id: "a", turnStatus: "idle" as const },
			{ id: "b", turnStatus: "idle" as const },
		];
		const shown = withLocalRunning(server, [
			entry("a", "running"),
			entry("b", "idle"),
		]);
		expect(shown.map((chat) => chat.turnStatus)).toEqual(["running", "idle"]);
	});
	it("leaves the list as it is when nothing runs here", () => {
		const server = [{ id: "a", turnStatus: "idle" as const }];
		expect(withLocalRunning(server, [entry("a", "idle")])).toBe(server);
		expect(withLocalRunning(server, null)).toBe(server);
		expect(withLocalRunning(server, [entry("a", "running", false)])).toBe(
			server,
		);
	});
});
