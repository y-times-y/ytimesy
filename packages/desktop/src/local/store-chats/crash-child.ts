/**
 * The crash harness's writer (crash.test.ts runs it as a child process and
 * kills it). It writes a scripted turn through the real store and prints one
 * `ACK <op> items=<n>` line AFTER each write returned, so the parent knows
 * what was acknowledged. With `kill=<name>:<before|mid|after>:<nth>` it sends
 * itself SIGKILL at that write boundary (before BEGIN, before COMMIT, after
 * COMMIT before the acknowledgement).
 *
 *   node --import tsx crash-child.ts <dir> <keyHex> script|loop [kill=...]
 */
import fs from "node:fs";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { ChatStore } from "./store.ts";

const [directory, keyHex, mode, kill] = process.argv.slice(2) as [
	string,
	string,
	string,
	string | undefined,
];
const spec = kill?.startsWith("kill=") ? kill.slice(5).split(":") : null;
const counts = new Map<string, number>();
const store = ChatStore.open(directory, Buffer.from(keyHex, "hex"), {
	hook: (point) => {
		if (!spec) return;
		const [name, phase, nth] = spec as [string, string, string];
		if (point !== `${name}:${phase}`) return;
		counts.set(point, (counts.get(point) ?? 0) + 1);
		if (counts.get(point) !== Number(nth)) return;
		fs.writeSync(1, "KILL\n");
		process.kill(process.pid, "SIGKILL");
	},
});

const item = (id: string, kind: string, text: string) =>
	({ kind, id, text }) as unknown as SessionItem;
const body = (n: number) => `content ${n} ${"x".repeat(300)}`;
let items: SessionItem[] = [];
let ops = 0;
const ack = (label: string) =>
	fs.writeSync(1, `ACK ${ops++} ${label} items=${items.length}\n`);

if (mode === "loop") {
	// A continuous writer for random kills.
	items = [item("u", "userMessage", "go")];
	store.receiveTurn({
		chatId: "L",
		turnId: "t",
		epoch: "e1",
		fromId: "u",
		items: [item("u", "userMessage", "go")],
		messages: [],
		messagesFrom: 0,
	});
	ack("receipt");
	for (let n = 0; ; n++) {
		items = [...items, item(`a${n}`, "agentMessage", body(n))];
		store.appendProgress("L", "t", "u", items);
		ack("progress");
	}
}

// The scripted turn: receipt, 12 progress items, a tool call (journal start,
// in-progress item, finish), a checkpoint, more progress, the finalize.
items = [item("u", "userMessage", "do it")];
store.receiveTurn({
	chatId: "C",
	turnId: "t",
	epoch: "e1",
	fromId: "u",
	items,
	messages: [{ role: "user", content: "do it" }],
	messagesFrom: 0,
});
ack("receipt");
for (let n = 0; n < 12; n++) {
	items = [...items, item(`a${n}`, "agentMessage", body(n))];
	store.appendProgress("C", "t", "u", items);
	ack("progress");
}
store.claimCall("C", "call-1", "e1");
ack("tool-start");
items = [
	...items,
	{
		kind: "dynamicToolCall",
		id: "t:call-1",
		tool: "bash",
		status: "inProgress",
	} as unknown as SessionItem,
];
store.appendProgress("C", "t", "u", items);
ack("tool-item");
store.completeCall("C", { id: "call-1", ok: true, result: "ok" });
ack("tool-complete");
items = items.map((entry) =>
	entry.id === "t:call-1"
		? ({ ...entry, status: "completed" } as SessionItem)
		: entry,
);
store.appendProgress("C", "t", "u", items);
ack("tool-finish");
const messages = Array.from({ length: 12 }, (_, n) => ({
	role: "assistant",
	content: body(n),
}));
store.checkpoint({
	chatId: "C",
	turnId: "t",
	fromId: "u",
	items,
	messages,
	messagesFrom: 0,
});
ack("checkpoint");
for (let n = 12; n < 15; n++) {
	items = [...items, item(`a${n}`, "agentMessage", body(n))];
	store.appendProgress("C", "t", "u", items);
	ack("progress");
}
items = [...items, item("final", "agentMessage", "done")];
store.finalizeTurn({
	chatId: "C",
	turnId: "t",
	state: "completed",
	fromId: "u",
	items,
	messages: [...messages, { role: "assistant", content: "done" }],
	messagesFrom: 0,
});
ack("finalize");
store.close();
