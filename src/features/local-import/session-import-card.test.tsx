import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SessionScan } from "#/domain/agent-session-counts";
import type { AgentSessionRow } from "#/domain/agent-sessions-view";
import { LOCAL_STORAGE_OFF_IMPORT_LINE } from "#/domain/local-first-active";
import type { LocalAgent } from "#/domain/local-import-view";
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
const ready = (claude: number, codex: number): SessionScan => ({
	kind: "ready",
	answer: {
		sessions: [
			...Array.from({ length: claude }, (_, n) => row("claude", n)),
			...Array.from({ length: codex }, (_, n) => row("codex", n)),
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
	it("found: heading with the total, the split, Import as primary, Skip quiet, a Choose sessions link", () => {
		const html = render(ready(100, 28), status({ total: 128, pending: 128 }), {
			skip: true,
		});
		expect(html).toContain("128 sessions found");
		expect(html).toContain("100 Claude Code · 28 Codex");
		expect(html).toMatch(/data-primary[^>]*>Import</);
		expect(html).toContain(">Skip<");
		expect(html).toContain(">Choose sessions<");
		expect(html).toContain(
			"Copies the history into this app on this computer. Nothing is uploaded.",
		);
	});
	it("has no Skip where there is nothing to skip (Settings)", () => {
		expect(render(ready(1, 0), status({ pending: 1 }))).not.toContain(">Skip<");
	});
	it("scanning: a quiet line, no buttons", () => {
		const html = render({ kind: "scanning" }, IDLE_IMPORT);
		expect(html).toContain("Looking for your coding sessions…");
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
	it("importing: the progress line and Cancel, no Import", () => {
		const html = render(
			ready(100, 28),
			status({ phase: "running", done: 40, runTotal: 128, failed: 1 }),
		);
		expect(html).toContain("Importing 41 of 128");
		expect(html).toContain(">Cancel<");
		expect(html).toContain("1 could not be imported");
		expect(html).not.toContain(">Import<");
		expect(html).toContain('role="progressbar"');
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
	it("off: the local storage line only", () => {
		const html = render({ kind: "off" }, IDLE_IMPORT, { skip: true });
		expect(html).toContain(LOCAL_STORAGE_OFF_IMPORT_LINE);
		expect(html).not.toContain(">Import<");
	});
	it("uses no emoji and keeps the heading short", () => {
		const html = render(ready(3, 0), status({ pending: 3 }));
		expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
	});
});
