import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
	type AgentSessionRow,
	type AgentSessionsAnswer,
	filterSessions,
	flattenGroups,
	groupSessionsByFolder,
	newerLine,
	noSessionsLine,
	sessionAge,
	sessionMatches,
	sessionSearchKey,
} from "#/domain/agent-sessions-view";
import {
	AgentSessionList,
	SESSION_NEWER_HEIGHT,
	SESSION_ROW_HEIGHT,
} from "./agent-session-list";

const NOW = 1_800_000_000_000;
const row = (over: Partial<AgentSessionRow>): AgentSessionRow => ({
	agent: "claude",
	id: "a".repeat(24),
	title: "Fix the login redirect",
	folder: "/Users/me/app",
	display: "~/app",
	branch: "main",
	messages: 12,
	updatedAt: NOW - 5 * 60_000,
	...over,
});

describe("grouping and search", () => {
	it("puts the current project's folder first, then the most recent", () => {
		const groups = groupSessionsByFolder(
			[
				row({ id: "1", folder: "/a", display: "~/a", updatedAt: NOW - 1000 }),
				row({ id: "2", folder: "/b", display: "~/b", updatedAt: NOW - 9000 }),
				row({ id: "3", folder: "/c", display: "~/c", updatedAt: NOW - 500 }),
			],
			"/b",
		);
		expect(groups.map((group) => group.folder)).toEqual(["/b", "/c", "/a"]);
		expect(groups[0]?.current).toBe(true);
	});

	it("matches every word against title, folder, branch and agent name", () => {
		const session = row({ title: "Add rate limits", branch: "feat/limits" });
		expect(sessionMatches(session, "rate limits")).toBe(true);
		expect(sessionMatches(session, "claude code")).toBe(true);
		expect(sessionMatches(session, "feat app")).toBe(true);
		expect(sessionMatches(session, "rate zebra")).toBe(false);
		expect(sessionMatches(session, "  ")).toBe(true);
	});

	it("says how long ago in short units", () => {
		expect(sessionAge(NOW - 5_000, NOW)).toBe("just now");
		expect(sessionAge(NOW - 5 * 60_000, NOW)).toBe("5 min ago");
		expect(sessionAge(NOW - 3 * 3_600_000, NOW)).toBe("3 h ago");
		expect(sessionAge(NOW - 2 * 86_400_000, NOW)).toBe("2 d ago");
	});
});

describe("AgentSessionList", () => {
	const answer: AgentSessionsAnswer = {
		sessions: [
			row({ id: "1" }),
			row({
				id: "2",
				agent: "codex",
				title: null,
				folder: "/Users/me/other",
				display: "~/other",
			}),
		],
		problems: [
			{ agent: "opencode", message: "Could not read OpenCode sessions." },
		],
		withoutFolder: 0,
		truncated: false,
	};
	const render = (query = "", folder: string | null = "/Users/me/app") =>
		renderToStaticMarkup(
			<AgentSessionList
				answer={answer}
				query={query}
				currentFolder={folder}
				now={NOW}
				onChoose={() => undefined}
			/>,
		);

	it("shows the title, message count, age and the current project's group first", () => {
		const html = render();
		expect(html).toContain("Fix the login redirect");
		expect(html).toContain("12 messages");
		expect(html).toContain("5 min ago");
		expect(html).toContain("Untitled session");
		expect(html.indexOf("~/app")).toBeLessThan(html.indexOf("~/other"));
		expect(html).toContain("This project");
	});

	it("says one short line for each agent with none, with where it looked in a tooltip", () => {
		const html = render();
		expect(html).toContain(noSessionsLine("gemini"));
		expect(html).toContain('title="Looked in ~/.gemini/tmp"');
		expect(html).not.toContain(noSessionsLine("claude"));
		expect(html).toContain("Could not read OpenCode sessions.");
	});

	it("keeps those lines out of a search and says when nothing matches", () => {
		const html = render("zebra");
		expect(html).toContain("No session matches.");
		expect(html).not.toContain("No Gemini CLI sessions found");
	});

	it("uses no emoji", () => {
		expect(render()).not.toMatch(/\p{Extended_Pictographic}/u);
	});
});

describe("a session with newer messages in its original", () => {
	const answer: AgentSessionsAnswer = {
		sessions: [
			row({ id: "1", newer: true }),
			row({ id: "2", agent: "codex", title: "Plain one" }),
		],
		problems: [],
		withoutFolder: 0,
		truncated: false,
	};
	const html = renderToStaticMarkup(
		<AgentSessionList
			answer={answer}
			query=""
			currentFolder={null}
			now={NOW}
			onChoose={() => undefined}
			onImportAsNew={() => undefined}
		/>,
	);

	it("says so in one short line that names the tool, with one action", () => {
		expect(newerLine("claude")).toBe("Newer in Claude Code");
		expect(html.match(/Newer in Claude Code/g)).toHaveLength(1);
		expect(html.match(/Import as new chat/g)).toHaveLength(1);
		expect(html).toContain('data-newer="1"');
		expect(html).not.toContain("Newer in Codex");
	});

	it("keeps the action a button of its own, outside the row's button", () => {
		expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>).)*<button/s);
		expect(html).toMatch(
			/<button[^>]*class="agent-sessions-newer-action"[^>]*>Import as new chat<\/button>/,
		);
	});

	it("gives that row its own fixed height and leaves the others at theirs", () => {
		expect(html).toContain(`height:${SESSION_NEWER_HEIGHT}px`);
		expect(html).toContain(`height:${SESSION_ROW_HEIGHT}px`);
		expect(SESSION_NEWER_HEIGHT).toBeGreaterThan(SESSION_ROW_HEIGHT);
	});

	it("shows no line and no action without the action's handler (an older caller)", () => {
		const plain = renderToStaticMarkup(
			<AgentSessionList
				answer={answer}
				query=""
				currentFolder={null}
				now={NOW}
				onChoose={() => undefined}
			/>,
		);
		expect(plain).not.toContain("Import as new chat");
		expect(plain).not.toContain("Newer in");
	});

	it("uses no emoji", () => {
		expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
	});
});

describe("search and flat list helpers", () => {
	it("builds a row's search key once and filters by it", () => {
		const rows = [
			row({ id: "1", title: "Add rate limits" }),
			row({ id: "2", title: "Fix login" }),
		];
		expect(sessionSearchKey(rows[0] as AgentSessionRow)).toBe(
			sessionSearchKey(rows[0] as AgentSessionRow),
		);
		expect(filterSessions(rows, "rate").map((r) => r.id)).toEqual(["1"]);
		expect(filterSessions(rows, "  ")).toBe(rows);
		expect(filterSessions(rows, "zebra")).toEqual([]);
	});

	it("flattens groups into a heading then its sessions", () => {
		const groups = groupSessionsByFolder(
			[
				row({ id: "1", folder: "/a", display: "~/a" }),
				row({ id: "2", folder: "/a", display: "~/a", updatedAt: NOW - 9 }),
				row({ id: "3", folder: "/b", display: "~/b", updatedAt: NOW - 99 }),
			],
			null,
		);
		expect(flattenGroups(groups).map((i) => i.kind)).toEqual([
			"folder",
			"session",
			"session",
			"folder",
			"session",
		]);
	});

	it("writes an old date without building a formatter per call", () => {
		expect(sessionAge(NOW - 90 * 86_400_000, NOW)).toMatch(
			/^[A-Z][a-z]{2} \d+, \d{4}$/,
		);
	});
});
