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

/** `turns` turns of about eight items each. */
export function makeChat(turns: number): SessionItem[] {
	const items: SessionItem[] = [];
	for (let t = 0; t < turns; t++) {
		const id = (name: string) => SessionItemId(`t${t}-${name}`);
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
	}
	return items;
}

type Api = {
	mount(turns: number): number;
	/** One progress snapshot of a running turn: new objects, the last reply grown. */
	stream(chunk: string): number;
	setStatic(on: boolean): void;
	itemCount(): number;
	nodes(): number;
	mountedRows(): number;
	scroller(): HTMLElement | null;
};

let chat: SessionItem[] = [];
let streamedText = "";
let setView: (items: SessionItem[], running: boolean) => void = () => undefined;
const root = createRoot(document.getElementById("root") as HTMLElement);

import { useEffect, useState } from "react";
function Host() {
	const [state, set] = useState<{ items: SessionItem[]; running: boolean }>({ items: [], running: false });
	useEffect(() => {
		setView = (items, running) => flushSync(() => set({ items, running }));
	}, []);
	return (
		<div style={{ height: "100%", display: "flex", flexDirection: "column" }}>
			<SessionTimeline items={state.items} turnStatus={state.running ? "running" : "completed"} fill />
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

const api: Api = {
	mount(turns) {
		chat = makeChat(turns);
		streamedText = "";
		const start = performance.now();
		setView(chat, false);
		return performance.now() - start;
	},
	stream(chunk) {
		streamedText += chunk;
		// As a server snapshot arrives: parsed JSON, so every item and every
		// string is a new object (not the previous snapshot's), the last reply longer.
		// Parsing is the network layer's cost and is not timed here.
		const next = JSON.parse(JSON.stringify(chat)) as SessionItem[];
		next.push({ kind: "agentMessage", id: SessionItemId("live"), text: streamedText, streaming: true } as SessionItem);
		const start = performance.now();
		setView(next, true);
		return performance.now() - start;
	},
	setStatic(on) {
		document.documentElement.toggleAttribute("data-static", on);
	},
	itemCount: () => chat.length,
	nodes: () => document.getElementsByTagName("*").length,
	mountedRows: () => document.querySelectorAll(".session-timeline > li").length,
	scroller: () => scroller() as HTMLElement | null,
};
(window as unknown as { harness: Api; makeChat: typeof makeChat }).harness = api;
(window as unknown as { makeChat: typeof makeChat }).makeChat = makeChat;
