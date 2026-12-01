/**
 * A long chat in the real transcript component, with what a person scrolls,
 * and what a running turn does to it, measured (long-chat-serve.mts drives
 * it). The items are synthetic but shaped like a real long chat: replies with
 * markdown and code, commands with large output, file changes with diffs.
 */
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import "../../../src/styles.css";
import { SessionItemId } from "../../../src/domain/ids";
import type { SessionItem } from "../../../src/domain/session-item";
import { SessionTimeline } from "../../../src/features/sessions/session-timeline";
import {
	OPEN_PAGE_TURNS,
	SNAPSHOT_TURNS,
	latestTranscriptPage,
	transcriptPageBefore,
	withEarlierPages,
	withOlderPage,
	withoutDistantPages,
} from "../../../src/domain/transcript-page";

const REPLY = `Looking at the failing test, the parser drops the trailing token when the input ends without a newline.

- the tokenizer returns early on EOF
- \`flush()\` is never called on that path
- the fixture hides it because every sample ends with a newline

\`\`\`ts
export function parse(input: string) {
	const tokens = tokenize(input);
	for (const token of tokens) visit(token);
	return finish(tokens);
}
\`\`\`

I'll fix \`tokenize\` to flush at the end and add a case without a trailing newline.`;

const DIFF = Array.from(
	{ length: 40 },
	(_, i) => `${i % 3 ? " " : "+"} const value${i} = compute(${i}); // line ${i}`,
).join("\n");

function line(i: number) {
	return `${String(i).padStart(5)}  PASS  src/parser/case-${i}.test.ts (${(i % 90) + 10} ms)\n`;
}

function output(kilobytes: number, salt: number) {
	let text = "";
	for (let i = 0; text.length < kilobytes * 1024; i++) text += line(i + salt);
	return text;
}

const TURN_ITEM_NAMES = ["u", "a0", "c0", "c1", "c2", "f", "a1"];

/** Turn `t`'s seven items: a message, a reply, three commands (one with 48 KB of output), a diff, a long reply. */
export function turnItems(t: number): SessionItem[] {
	const id = (name: string) => SessionItemId(`t${t}-${name}`);
	const items: SessionItem[] = [];
	items.push({ kind: "userMessage", id: id("u"), text: `Turn ${t}: please keep going with the parser fixes and run the tests again.` } as SessionItem);
	items.push({ kind: "agentMessage", id: id("a0"), text: REPLY, phase: "commentary" } as SessionItem);
	for (let c = 0; c < 3; c++)
		items.push({
			kind: "commandExecution",
			id: id(`c${c}`),
			command: `pnpm vitest run src/parser --reporter=verbose # ${c}`,
			cwd: "/work/app",
			status: "completed",
			output: output(c === 2 ? 48 : 4, t * 7 + c),
			exitCode: 0,
		} as SessionItem);
	items.push({
		kind: "fileChange",
		id: id("f"),
		status: "completed",
		changes: [{ path: `src/parser/case-${t}.ts`, change: "update", additions: 28, deletions: 4, preview: DIFF }],
	} as SessionItem);
	items.push({ kind: "agentMessage", id: id("a1"), text: REPLY + "\n\n" + REPLY, phase: "final_answer" } as SessionItem);
	return items;
}

/** Turns `from` (inclusive) to `to` (exclusive). */
function turnRange(from: number, to: number) {
	const items: SessionItem[] = [];
	for (let t = Math.max(0, from); t < to; t++) items.push(...turnItems(t));
	return items;
}

/**
 * The synthetic chat's "server": items made on demand, so the page holds only
 * what the app holds (a whole 40,000-item chat in the page would be most of
 * its heap). Pages are cut by the server's own rules (transcriptPageBefore).
 */
const WINDOW_TURNS = 40;
function olderPage(turns: number, beforeId: string) {
	const match = /^t(\d+)-(\w+)$/.exec(beforeId);
	if (!match) return null;
	const t = Number(match[1]);
	const slot = TURN_ITEM_NAMES.indexOf(match[2] as string);
	if (t >= turns || slot < 0) return null;
	const from = Math.max(0, t - WINDOW_TURNS);
	const window = [...turnRange(from, t), ...turnItems(t).slice(0, slot)];
	const page = transcriptPageBefore(window, window.length);
	return { items: page.items, hasOlderItems: page.hasOlderItems || from > 0 };
}

type View = { agentSessionId: string; items: readonly SessionItem[]; hasOlderItems: boolean };

type Api = {
	/** Opens a chat of `turns` turns on its latest page, as the app does. */
	mount(turns: number): number;
	/** One progress snapshot of a running turn (its last turns as new objects), merged as the app merges it. */
	stream(chunk: string): number;
	/** Items the page holds, and whether older ones are left to read. */
	held(): { items: number; hasOlder: boolean; loading: boolean };
	itemCount(): number;
	nodes(): number;
	mountedRows(): number;
	scroller(): HTMLElement | null;
};

/** ?release=0 holds every page read, as the app did before withoutDistantPages. */
const release = new URLSearchParams(location.search).get("release") !== "0";
/** ?all=1 opens holding every item (as after reading back to the start), without paging there. */
const holdAll = new URLSearchParams(location.search).get("all") === "1";
let turnCount = 0;
let streamedText = "";
let view: View = { agentSessionId: "chat", items: [], hasOlderItems: false };
let running = false;
let loading = false;
let atEnd = true;
let render: () => void = () => undefined;
const root = createRoot(document.getElementById("root") as HTMLElement);

function setView(next: View) {
	view = next;
	flushSync(() => render());
}

/** The older page, as the server answers it a moment later. */
function loadOlder() {
	if (loading || !view.hasOlderItems) return;
	const beforeId = view.items[0]?.id;
	if (!beforeId) return;
	loading = true;
	setTimeout(() => {
		const page = olderPage(turnCount, beforeId);
		loading = false;
		if (page) setView(withOlderPage(view, { ...page, chatId: "chat", beforeId }));
	}, 20);
}

function onReaderAtEnd(end: boolean) {
	atEnd = end;
	if (end && release) setTimeout(() => setView(withoutDistantPages(view)), 0);
}

import { useReducer } from "react";
function Host() {
	const [, bump] = useReducer((n: number) => n + 1, 0);
	render = bump;
	return (
		<div style={{ height: "100%", display: "flex", flexDirection: "column" }}>
			<SessionTimeline
				items={view.items}
				turnStatus={running ? "running" : "completed"}
				olderItems={view.hasOlderItems ? { loading, onLoad: loadOlder } : undefined}
				onReaderAtEnd={onReaderAtEnd}
				fill
			/>
		</div>
	);
}
root.render(<Host />);

function scroller() {
	// The transcript's scroll container: the scrolling element with the most to scroll.
	let best: HTMLElement | null = null;
	for (const element of document.querySelectorAll<HTMLElement>("*")) {
		const overflow = getComputedStyle(element).overflowY;
		if (overflow !== "auto" && overflow !== "scroll") continue;
		if (element.scrollHeight <= element.clientHeight + 50) continue;
		if (!best || element.scrollHeight > best.scrollHeight) best = element;
	}
	return best ?? (document.scrollingElement as HTMLElement | null);
}

let chunks = 0;
const api: Api = {
	mount(turns) {
		turnCount = turns;
		streamedText = "";
		chunks = 0;
		const start = performance.now();
		if (holdAll) {
			setView({ agentSessionId: "chat", items: turnRange(0, turns), hasOlderItems: false });
			return performance.now() - start;
		}
		const tail = turnRange(turns - WINDOW_TURNS, turns);
		const page = latestTranscriptPage(tail, OPEN_PAGE_TURNS);
		setView({ agentSessionId: "chat", items: page.items, hasOlderItems: page.hasOlderItems || turns > WINDOW_TURNS });
		return performance.now() - start;
	},
	stream(chunk) {
		// A reply in paragraphs, as replies are written.
		chunks++;
		streamedText += chunks % 6 === 0 ? `${chunk.trim()}\n\n` : chunk;
		running = true;
		const live = { kind: "agentMessage", id: SessionItemId("live"), text: streamedText, streaming: true } as SessionItem;
		// The server's snapshot: the chat's last turns, parsed afresh (new objects).
		const page = latestTranscriptPage([...turnRange(turnCount - SNAPSHOT_TURNS - 2, turnCount), live], SNAPSHOT_TURNS);
		const snapshot = { agentSessionId: "chat", items: page.items.map((item) => ({ ...item }) as SessionItem), hasOlderItems: page.hasOlderItems };
		const merged = withEarlierPages(view, snapshot);
		const start = performance.now();
		setView(release && atEnd ? withoutDistantPages(merged) : merged);
		return performance.now() - start;
	},
	held: () => ({ items: view.items.length, hasOlder: view.hasOlderItems, loading }),
	itemCount: () => turnCount * TURN_ITEM_NAMES.length,
	nodes: () => document.getElementsByTagName("*").length,
	mountedRows: () => document.querySelectorAll(".session-timeline > li").length,
	scroller: () => scroller() as HTMLElement | null,
};
(window as unknown as { harness: Api }).harness = api;
