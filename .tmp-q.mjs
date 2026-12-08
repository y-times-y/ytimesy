import { readFileSync } from "node:fs";
import pg from "pg";

const s = JSON.parse(
	readFileSync("/private/tmp/claude-501/p3-proof/stack.json", "utf8"),
);
const c = new pg.Client({ connectionString: s.databaseUrl });
await c.connect();
const rows = (
	await c.query(
		"select left(id::text,8) id, content_home, execution_place, left(device_id::text,8) dev, turn_status, left(coalesce(title,''),30) title, created_at from agent_session where id::text like '8c3753e3%' or id::text like 'd767535f%'",
	)
).rows;
console.log(JSON.stringify(rows));
console.log(
	JSON.stringify(
		(
			await c.query(
				"select left(id::text,8) id, name, last_seen_at, hub_connected, revoked_at from local_device order by created_at",
			)
		).rows,
	),
);
await c.end();
