import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SessionScan } from "#/domain/agent-session-counts";
import type { AgentSessionRow } from "#/domain/agent-sessions-view";
import { LOCAL_STORAGE_OFF_IMPORT_LINE } from "#/domain/local-first-active";
import { LOCAL_AGENTS, type LocalAgent } from "#/domain/local-import-view";
import {
	IDLE_IMPORT,
	type SessionImportStatus,
} from "#/domain/session-import-view";
import { SessionImportCard } from "./session-import-card";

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
const ready = (
	claude: number,
	codex: number,
	others: Partial<Record<LocalAgent, number>> = {},
): SessionScan => ({
	kind: "ready",
	answer: {
		sessions: [
			...Array.from({ length: claude }, (_, n) => row("claude", n)),
			...Array.from({ length: codex }, (_, n) => row("codex", n)),
			...Object.entries(others).flatMap(([agent, count]) =>
				Array.from({ length: count }, (_, n) => row(agent as LocalAgent, n)),
			),
		],
		problems: [],
		withoutFolder: 0,
		truncated: false,
	},
});
const status = (over: Partial<SessionImportStatus> = {}) => ({
	...IDLE_IMPORT,
	...over,
});
const render = (
	scan: SessionScan,
	s: SessionImportStatus,
	extra: { skip?: boolean } = {},
) =>
	renderToStaticMarkup(
		<SessionImportCard
			scan={scan}
			status={s}
			onImport={() => {}}
			onCancel={() => {}}
			onChoose={() => {}}
			{...(extra.skip ? { onSkip: () => {} } : {})}
		/>,
	);

describe("the import card", () => {
	it("found: title, one line, a row per agent with count, a total, Import white-primary, Skip quiet, Choose sessions", () => {
		const html = render(ready(100, 28), status({ total: 128, pending: 128 }), {
			skip: true,
		});
		expect(html).toContain("Sessions detected");
		expect(html).toContain(
			"Found on this computer. Importing copies them here; nothing is uploaded.",
		);
		expect(html).toMatch(/Claude Code<\/span><span class="sic-count">100</);
		expect(html).toMatch(/Codex<\/span><span class="sic-count">28</);
		expect(html).toContain("128 sessions");
		expect(html).toMatch(/sic-primary[^>]*data-primary[^>]*>Import</);
		expect(html).toMatch(/sic-ghost[^>]*>Skip</);
		expect(html).toContain(">Choose sessions<");
		expect(html).toContain(
			"Copies the history into this app on this computer. Nothing is uploaded.",
		);
	});
	it("shows each agent's mark at one size, and hides agents with none", () => {
		const all = ready(10, 9, {
			opencode: 8,
			pi: 7,
			grok: 6,
			gemini: 5,
			cursor: 4,
		});
		const html = render(all, status({ pending: 49 }));
		for (const agent of LOCAL_AGENTS) {
			expect(html).toMatch(
				new RegExp(
					`data-agent="${agent}"><svg(?=[^>]*width="18")(?=[^>]*height="18")`,
				),
			);
		}
		const none = render(ready(3, 0, { cursor: 1 }), status({ pending: 4 }));
		expect(none).toContain('data-agent="claude"');
		expect(none).toContain('data-agent="cursor"');
		expect(none).not.toContain('data-agent="codex"');
		expect(none).not.toContain('data-agent="grok"');
	});
	it("orders the rows by count", () => {
		const html = render(ready(2, 9), status({ pending: 11 }));
		expect(html.indexOf("Codex")).toBeLessThan(html.indexOf("Claude Code"));
	});
	it("has no Skip where there is nothing to skip (Settings)", () => {
		expect(render(ready(1, 0), status({ pending: 1 }))).not.toContain(">Skip<");
	});
	it("scanning: a skeleton of placeholder rows, no buttons", () => {
		const html = render({ kind: "scanning" }, IDLE_IMPORT);
		expect(html).toContain("Looking for your coding sessions…");
		expect(html).toContain('aria-busy="true"');
		expect(html).not.toContain(">Import<");
	});
	it("none and error", () => {
		expect(render(ready(0, 0), IDLE_IMPORT)).toContain(
			"No coding sessions found",
		);
		expect(render({ kind: "error" }, IDLE_IMPORT)).toContain(
			"Could not read the sessions on this computer.",
		);
	});
	it("importing: a thin bar, the progress line, the failures and Cancel, no Import", () => {
		const html = render(
			ready(100, 28),
			status({ phase: "running", done: 40, runTotal: 128, failed: 1 }),
		);
		expect(html).toContain("Importing 41 of 128");
		expect(html).toContain(">Cancel<");
		expect(html).toContain("1 could not be imported");
		expect(html).not.toContain(">Import<");
		expect(html).toContain('role="progressbar"');
		expect(html).toContain('aria-valuenow="40"');
	});
	it("done: Imported N sessions, and Import new (n) only when new ones appear", () => {
		const done = render(ready(100, 28), status({ total: 128, imported: 128 }));
		expect(done).toContain("Imported 128 sessions");
		expect(done).not.toContain("Import new");
		const more = render(
			ready(100, 32),
			status({ total: 132, imported: 128, pending: 4 }),
		);
		expect(more).toContain("Import new (4)");
	});
	it("off: the local storage line instead of the detected line, no rows, no Import", () => {
		const html = render({ kind: "off" }, IDLE_IMPORT, { skip: true });
		expect(html).toContain(LOCAL_STORAGE_OFF_IMPORT_LINE);
		expect(html).not.toContain("nothing is uploaded");
		expect(html).not.toContain(">Import<");
	});
	it("the modal keeps its dialog title and description out of the panel's markup rules", () => {
		const html = render(ready(3, 0), status({ pending: 3 }));
		expect(html).toContain('aria-label="Import coding sessions"');
		expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
	});
});

describe("one primary, no blue", () => {
	const dir = import.meta.dirname;
	const css = (name: string) => readFileSync(join(dir, name), "utf8");
	it("no stylesheet of the import flow uses blue", () => {
		for (const file of readdirSync(dir).filter((f) => f.endsWith(".css")))
			expect(css(file), file).not.toMatch(
				/accent-blue|#3b82f6|#2563eb|#60a5fa|#1d4ed8|\bblue\b/i,
			);
	});
	it("every primary action shares the white-on-dark rule", () => {
		const shared = css("import-primary.css");
		for (const selector of [
			".sic-primary",
			".agent-session-dialog-actions button[data-primary]",
			".desktop-handoff-primary",
		])
			expect(shared).toContain(selector);
		expect(shared).toContain("background: var(--foreground)");
		expect(shared).toContain("color: var(--background)");
		// The surfaces no longer paint their own primary.
		expect(css("desktop-handoff.css")).not.toMatch(
			/\.desktop-handoff-primary \{[^}]*background/,
		);
		expect(css("agent-session-list.css")).not.toContain("button[data-primary]");
	});
});
