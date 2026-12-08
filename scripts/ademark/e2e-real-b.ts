// Phase B: a new chat that runs in the cloud, as far as this stack allows.
// Records exactly what the page, the database and the Worker log show.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import {
	COMPOSER,
	attachTo,
	enter,
	press,
	shot,
	waitFor,
} from "./e2e-real-lib";

const { values } = parseArgs({ options: { out: { type: "string" } } });
const out = resolve(values.out as string);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	databaseUrl: string;
};
const c = await attachTo(19450);
const db = new pg.Client({ connectionString: stack.databaseUrl });
await db.connect();
const r: Record<string, unknown> = {};
await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
await delay(1500);
r.whereOptionsText = await c.eval(
	`document.querySelector('[data-kind=where-it-runs]').outerHTML.slice(0,900)`,
	false,
);
await c.eval(
	`document.querySelector('[data-kind=where-it-runs] button').click()`,
	false,
);
await delay(600);
r.optionsAfterOpen = await c.eval(
	`[...document.querySelectorAll('[role=option]')].map(e=>e.outerHTML.slice(0,260))`,
	false,
);
await c.eval(
	`[...document.querySelectorAll('[role=option]')].find(e=>e.textContent.trim()==='Cloud').click()`,
	false,
);
await delay(2500);
r.afterCloudClick = await c.eval(
	`document.querySelector('[data-kind=where-it-runs]')?.innerText`,
	false,
);
await shot(c, join(out, "b-cloud-chosen.png"));
r.pageText = (await c.eval<string>("document.body.innerText", false))
	.split("Session")
	.slice(-1)[0]
	?.slice(0, 700);
// Send a small message.
await c.eval(`${COMPOSER}.focus()`, false);
await c.eval(`${COMPOSER}.select()`, false);
await c.send("Input.insertText", { text: "Reply with the single word cloud." });
await delay(300);
const t0 = Date.now();
await enter(c);
await delay(40_000);
r.urlAfter = await c.eval("location.pathname", false);
r.textAfter40s = (await c.eval<string>("document.body.innerText", false))
	.split("Session")
	.slice(-1)[0]
	?.slice(0, 1200);
const id = String(r.urlAfter).split("/thread/")[1];
if (id) {
	r.row = (
		await db.query(
			`select execution_place, content_home, status, turn_status, workspace_id is not null as has_ws from agent_session where id=$1`,
			[id],
		)
	).rows[0];
	r.turns = (
		await db.query(
			`select state, executor, run_attempts from api_turn where session_id=$1`,
			[id],
		)
	).rows;
}
r.elapsedMs = Date.now() - t0;
await shot(c, join(out, "b-cloud-after.png"));
writeFileSync(join(out, "results-b.json"), JSON.stringify(r, null, 2));
console.log(JSON.stringify(r, null, 2));
await db.end();
process.exit(0);
