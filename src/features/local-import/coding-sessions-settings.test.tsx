import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SessionScan } from "#/domain/agent-session-counts";
import type {
	AgentSessionRow,
	AgentSessionsAnswer,
} from "#/domain/agent-sessions-view";
import { LOCAL_STORAGE_OFF_IMPORT_LINE } from "#/domain/local-first-active";
import type { LocalAgent } from "#/domain/local-import-view";
import { IDLE_IMPORT } from "#/domain/session-import-view";
import { CodingSessionsView } from "./coding-sessions-settings";

const row = (agent: LocalAgent, n: number): AgentSessionRow => ({
	agent,
	id: `${agent}-${n}`.padEnd(24, "0"),
	title: "t",
	folder: "/a",
	display: "~/a",
	branch: null,
	messages: 3,
	updatedAt: 1,
});
const answer = (
	over: Partial<AgentSessionsAnswer> = {},
): AgentSessionsAnswer => ({
	sessions: [row("claude", 1), row("claude", 2), row("codex", 1)],
	problems: [],
	withoutFolder: 0,
	truncated: false,
	...over,
});
const view = (scan: SessionScan) =>
	renderToStaticMarkup(
		<CodingSessionsView
			scan={scan}
			status={IDLE_IMPORT}
			onImport={() => {}}
			onCancel={() => {}}
			onChoose={() => {}}
			refreshing={false}
			onBrowse={() => {}}
			onRefresh={() => {}}
		/>,
	);

describe("Settings > Coding sessions", () => {
	it("carries the shared import card above the rows, with the live counts", () => {
		const html = view({ kind: "ready", answer: answer() });
		expect(html).toContain("Sessions detected");
		expect(html).toContain("3 sessions");
		expect(html).toContain("data-primary");
		expect(html).not.toContain(">Skip<");
	});
	it("scanning: every agent row says it is looking, no Browse yet", () => {
		const html = view({ kind: "scanning" });
		expect(html).toContain("Claude Code");
		expect(html).toContain("Looking…");
		expect(html).not.toContain(">Browse<");
	});
	it("found: a count and a Browse button per agent that has sessions", () => {
		const html = view({ kind: "ready", answer: answer() });
		expect(html).toContain("2 sessions");
		expect(html).toContain("1 session<");
		expect(html.match(/>Browse</g)).toHaveLength(2);
		expect(html).toContain("None found");
	});
	it("none: an agent without sessions says so and has no Browse", () => {
		const html = view({ kind: "ready", answer: answer({ sessions: [] }) });
		expect(html).not.toContain(">Browse<");
		expect(html.match(/None found/g)).toHaveLength(7);
	});
	it("error: one agent's problem shows on its row only", () => {
		const html = view({
			kind: "ready",
			answer: answer({
				problems: [{ agent: "gemini", message: "Could not read Gemini CLI" }],
			}),
		});
		expect(html).toContain("Could not read Gemini CLI");
		expect(html).toContain("2 sessions");
	});
	it("the whole read failing says so once, with a way to retry", () => {
		const html = view({ kind: "error" });
		expect(html).toContain("Could not read the sessions on this computer.");
		expect(html).toContain('aria-label="Read the sessions again"');
	});
	it("off: the local storage line and no rows", () => {
		const html = view({ kind: "off" });
		expect(html).toContain(LOCAL_STORAGE_OFF_IMPORT_LINE);
		expect(html).not.toContain("Browse");
		expect(html).not.toContain("settings-row");
	});
	it("tells where it looks in a tooltip, and that it stays local", () => {
		const html = view({ kind: "ready", answer: answer() });
		expect(html).toContain("~/.claude/projects");
		expect(html).toContain("Read on this computer only.");
	});
	it("the keep-up-to-date switch has its short label, tooltip and last-checked line, and says nothing like 'imported'", () => {
		const html = renderToStaticMarkup(
			<CodingSessionsView
				scan={{ kind: "ready", answer: answer() }}
				status={IDLE_IMPORT}
				onImport={() => {}}
				onCancel={() => {}}
				onChoose={() => {}}
				refreshing={false}
				onBrowse={() => {}}
				onRefresh={() => {}}
				sync={{
					status: {
						enabled: true,
						lastCheckedAt: 1_000_000 - 120_000,
						lastNew: 3,
						lastRefreshed: 0,
						lastSkipped: 0,
						checking: false,
					},
					now: 1_000_000,
					onSet: () => {},
				}}
			/>,
		);
		expect(html).toContain("Keep my coding sessions up to date");
		expect(html).toContain(
			"Checks for new sessions on this computer and copies them here. Nothing is uploaded.",
		);
		expect(html).toContain("Last checked 2 minutes ago, 3 new");
		expect(html).toContain('aria-checked="true"');
	});
	it("the switch is left out where the app has no sync (a browser, an older app)", () => {
		expect(view({ kind: "ready", answer: answer() })).not.toContain(
			"Keep my coding sessions",
		);
	});
	it("a list cut at its bound shows 300+ on the agent that filled it", () => {
		const many = Array.from({ length: 300 }, (_, n) => row("codex", n));
		const html = view({
			kind: "ready",
			answer: answer({ sessions: many, truncated: true }),
		});
		expect(html).toContain("300+ sessions");
	});
});
