import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
	AdoptImportAnswer,
	AgentSessionRow,
	AgentSessionsAnswer,
} from "#/domain/agent-sessions-view";
import { adoptSession, wantsNewChat } from "./adopt-session";
import { AgentSessionList, SESSION_NEWER_HEIGHT } from "./agent-session-list";

const row = (over: Partial<AgentSessionRow> = {}): AgentSessionRow => ({
	agent: "claude",
	id: "a".repeat(24),
	title: "Fix the login redirect",
	folder: "/Users/me/app",
	display: "~/app",
	branch: "main",
	messages: 12,
	updatedAt: 1_800_000_000_000,
	...over,
});

/** The bridge of an app from before second chats: `adopt` takes the id and nothing else. */
function olderBridge() {
	const calls: unknown[][] = [];
	return {
		calls,
		adopt: (...args: unknown[]): Promise<AdoptImportAnswer> => {
			calls.push(args);
			return Promise.resolve({ ok: true, chatId: "chat-1", folder: "/w" });
		},
	};
}

describe("the page on an app from before second chats", () => {
	// Such an app lists sessions without `newer` on any row.
	const answer: AgentSessionsAnswer = {
		sessions: [row({ id: "1" }), row({ id: "2", agent: "codex" })],
		problems: [],
		withoutFolder: 0,
		truncated: false,
	};

	it("shows the list as it was: no line, no action, every row at its usual height", () => {
		const html = renderToStaticMarkup(
			<AgentSessionList
				answer={answer}
				query=""
				currentFolder={null}
				now={1_800_000_000_000}
				onChoose={() => undefined}
				onImportAsNew={() => undefined}
			/>,
		);
		expect(html).not.toContain("Newer in");
		expect(html).not.toContain("Import as new chat");
		expect(html).not.toContain("data-newer");
		expect(html).not.toContain(`height:${SESSION_NEWER_HEIGHT}px`);
	});

	it("never asks for a second chat of a row the app did not mark", () => {
		expect(wantsNewChat(row(), true)).toBe(false);
		expect(wantsNewChat(row({ newer: true }), true)).toBe(true);
		expect(wantsNewChat(row({ newer: true }), false)).toBe(false);
	});

	it("calls adopt exactly as before: the id alone, nothing else", async () => {
		const bridge = olderBridge();
		const opened = await adoptSession(bridge, "import-1", false);
		expect(opened).toEqual({ ok: true, chatId: "chat-1", folder: "/w" });
		expect(bridge.calls).toEqual([["import-1"]]);
	});

	it("passes the ask only when it is one", async () => {
		const bridge = olderBridge();
		await adoptSession(bridge, "import-2", true);
		expect(bridge.calls).toEqual([["import-2", { asNew: true }]]);
	});

	it("answers nothing, without throwing, where there is no bridge", async () => {
		expect(await adoptSession(undefined, "import-3", true)).toBeUndefined();
	});
});
