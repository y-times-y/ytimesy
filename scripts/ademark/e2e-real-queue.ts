// A follow-up sent while a turn is working (docs/research/e2e-real-2026-12-06.md,
// A): wall-clock times of the send, the first turn's end and the second turn's
// start/answer, to see how long a queued message waits. Same chat as e2e-real-a
// (the newest local chat of the app), real model.
//
//   node --import tsx scripts/ademark/e2e-real-queue.ts --out <dir> [--port 19450]
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { COMPOSER, attachTo, enter, waitFor } from "./e2e-real-lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19450" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	databaseUrl: string;
};
const c = await attachTo(Number(values.port));
const db = new pg.Client({ connectionString: stack.databaseUrl });
await db.connect();
const iso = (ms: number) => new Date(ms).toISOString().slice(11, 23);
const chatId = (await c.eval<string>("location.pathname", false)).split(
	"/thread/",
)[1] as string;
const send = async (message: string) => {
	await waitFor(c, COMPOSER, 15_000);
	await c.eval(`${COMPOSER}.focus()`, false);
	await c.eval(`${COMPOSER}.select()`, false);
	await c.send("Input.insertText", { text: message });
	await delay(300);
	const at = Date.now();
	await enter(c);
	return at;
};
const turns = async () =>
	(
		await db.query(
			`select to_char(created_at,'HH24:MI:SS.MS') c, to_char(updated_at,'HH24:MI:SS.MS') u, state from api_turn where session_id=$1 order by created_at`,
			[chatId],
		)
	).rows;
const before = (await turns()).length;
const t1 = await send(
	"Run `sleep 12 && echo q-one` in the shell, then reply with the single word one.",
);
await delay(4000);
const t2 = await send("Reply with the single word two, no tools.");
const sentAt: Record<string, string> = { m1: iso(t1), m2: iso(t2) };
// Poll until two new turns are completed.
const end = Date.now() + 120_000;
const seen: { at: string; users: number; assistants: number }[] = [];
while (Date.now() < end) {
	const rows = await turns();
	const done = rows.slice(before).filter((r) => r.state === "completed");
	seen.push({
		at: iso(Date.now()),
		users: await c.eval<number>(
			`document.querySelectorAll('[data-role=user]').length`,
			false,
		),
		assistants: await c.eval<number>(
			`document.querySelectorAll('[data-role=assistant]').length`,
			false,
		),
	});
	if (done.length >= 2) break;
	await delay(1000);
}
const result = {
	sentAt,
	turnsAfter: (await turns()).slice(before),
	texts: await c.eval<string[]>(
		`[...document.querySelectorAll('[data-role=assistant]')].map(e=>e.textContent.trim()).slice(-2)`,
		false,
	),
	timeline: seen.filter((_, i) => i % 3 === 0),
};
writeFileSync(join(out, "results-queue.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
await db.end();
c.close();
process.exit(0);
