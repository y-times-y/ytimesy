import { describe, expect, it } from "vitest";
import type { SidebarChat } from "./sidebar-chats";
import {
	buildSearchDocs,
	highlightParts,
	queryWords,
	rankSidebarSearch,
	searchStatusLine,
} from "./sidebar-search";

const project = (name: string) => ({ name, fullName: `acme/${name}` });
const row = (
	id: string,
	title: string,
	projectName: string,
	extra: Partial<SidebarChat> = {},
) => ({ chat: { id, title, ...extra }, project: project(projectName) });

const rows = [
	row("a", "Fix the login redirect", "web"),
	row("b", "Login page polish", "web"),
	row("c", "Refactor billing", "payments", { workingBranch: "feat/login-sso" }),
	row("d", "Notes", "login-service"),
	row("e", "Unrelated", "docs"),
];
const docs = buildSearchDocs(rows);

describe("queryWords", () => {
	it("lowercases, splits on spaces and drops empties", () => {
		expect(queryWords("  Login  PAGE ")).toEqual(["login", "page"]);
		expect(queryWords("   ")).toEqual([]);
	});
	it("caps the words so a pasted paragraph stays cheap", () => {
		expect(queryWords(Array(40).fill("x").join(" "))).toHaveLength(8);
	});
});

describe("rankSidebarSearch", () => {
	it("returns nothing for an empty query", () => {
		expect(rankSidebarSearch(docs, "  ")).toEqual([]);
	});
	it("ranks a title prefix above a title word, above project or branch", () => {
		expect(rankSidebarSearch(docs, "login").map((m) => m.id)).toEqual([
			"b",
			"a",
			"c",
			"d",
		]);
	});
	it("names the field that matched", () => {
		const fields = Object.fromEntries(
			rankSidebarSearch(docs, "login").map((m) => [m.id, m.field]),
		);
		expect(fields).toEqual({ b: "title", a: "title", c: "ref", d: "project" });
	});
	it("needs every word, across title, project and branch", () => {
		expect(
			rankSidebarSearch(docs, "billing payments").map((m) => m.id),
		).toEqual(["c"]);
		expect(rankSidebarSearch(docs, "billing nothing")).toEqual([]);
	});
	it("keeps the given order among equal ranks (newest activity first)", () => {
		const same = buildSearchDocs([
			row("x1", "Deploy one", "p"),
			row("x2", "Deploy two", "p"),
		]);
		expect(rankSidebarSearch(same, "deploy").map((m) => m.id)).toEqual([
			"x1",
			"x2",
		]);
	});
	it("matches without regard to case or accents", () => {
		const accent = buildSearchDocs([row("z", "Café menu", "p")]);
		expect(rankSidebarSearch(accent, "CAFE")).toHaveLength(1);
	});
	it("adds body hits last, with their snippet, unless a title already matched", () => {
		const body = new Map([
			["e", { snippet: "we saw the login loop here", position: 4 }],
			["a", { snippet: "login again", position: 1 }],
		]);
		const matches = rankSidebarSearch(docs, "login", body);
		expect(matches.map((m) => m.id)).toEqual(["b", "a", "c", "d", "e"]);
		expect(matches.find((m) => m.id === "e")).toMatchObject({
			field: "body",
			snippet: "we saw the login loop here",
			position: 4,
		});
		expect(matches.find((m) => m.id === "a")?.field).toBe("title");
	});
	it("a body hit for a chat that is not listed is ignored", () => {
		const body = new Map([["gone", { snippet: "login", position: 0 }]]);
		expect(
			rankSidebarSearch(docs, "login", body).some((m) => m.id === "gone"),
		).toBe(false);
	});
});

describe("highlightParts", () => {
	it("marks every occurrence of a word, keeping the original text", () => {
		expect(highlightParts("Fix Login, then login again", ["login"])).toEqual([
			{ text: "Fix ", hit: false },
			{ text: "Login", hit: true },
			{ text: ", then ", hit: false },
			{ text: "login", hit: true },
			{ text: " again", hit: false },
		]);
	});
	it("returns one plain part with no words or no match", () => {
		expect(highlightParts("Nothing", [])).toEqual([
			{ text: "Nothing", hit: false },
		]);
		expect(highlightParts("Nothing", ["zzz"])).toEqual([
			{ text: "Nothing", hit: false },
		]);
	});
	it("merges overlapping words into one mark", () => {
		expect(highlightParts("loginpage", ["login", "gin"])).toEqual([
			{ text: "login", hit: true },
			{ text: "page", hit: false },
		]);
	});
});

describe("searchStatusLine", () => {
	it("is short and counts", () => {
		expect(searchStatusLine(0, false)).toBe("No chats match");
		expect(searchStatusLine(1, false)).toBe("1 chat");
		expect(searchStatusLine(12, false)).toBe("12 chats");
		expect(searchStatusLine(3, true)).toBe("3 chats, indexing chats");
	});
});
