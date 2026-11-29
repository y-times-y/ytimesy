/**
 * Hyperdrive's connection limit to the production database
 * (src/domain/hyperdrive-connections.ts). The Alchemy stack only looks the
 * Hyperdrive config up (infra/alchemy/cloudflare.run.ts), so its limit is set
 * here, and only after the user approves it.
 *
 *   node --import tsx scripts/hyperdrive-connection-limit.ts plan
 *   node --import tsx scripts/hyperdrive-connection-limit.ts apply --limit 15 --confirm-production
 *
 * `plan` changes nothing: it prints the current limit, the database's
 * max_connections and how many connections its other clients hold (read only,
 * counts only), and whether the target fits. `apply` sets the limit.
 * Env: CLOUDFLARE_API_TOKEN, PRODUCTION_DATABASE_POOLER_URL (or _URL).
 */
import { parseArgs } from "node:util";
import pg from "pg";
import {
	HYPERDRIVE_CONNECTION_TARGET,
	hyperdriveConnectionLimitProblem,
} from "../src/domain/hyperdrive-connections";

const NAME = "ytimesy-production-postgres";
const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		limit: { type: "string" },
		"confirm-production": { type: "boolean", default: false },
	},
});
const command = positionals[0];
if (command !== "plan" && command !== "apply")
	throw new Error(
		"Usage: hyperdrive-connection-limit.ts plan|apply [--limit N]",
	);
const limit = Number(values.limit ?? HYPERDRIVE_CONNECTION_TARGET);

const token = process.env.CLOUDFLARE_API_TOKEN;
if (!token) throw new Error("CLOUDFLARE_API_TOKEN is not set.");
const api = "https://api.cloudflare.com/client/v4";
const headers = {
	authorization: `Bearer ${token}`,
	"content-type": "application/json",
};
const account = (
	(await (await fetch(`${api}/accounts`, { headers })).json()) as {
		result: { id: string }[];
	}
).result[0]?.id;
if (!account)
	throw new Error("No Cloudflare account is visible to this token.");
const configs = (
	(await (
		await fetch(`${api}/accounts/${account}/hyperdrive/configs`, { headers })
	).json()) as {
		result: { id: string; name: string; origin_connection_limit?: number }[];
	}
).result;
const config = configs.find((entry) => entry.name === NAME);
if (!config) throw new Error(`Hyperdrive config ${NAME} was not found.`);

const url = new URL(
	process.env.PRODUCTION_DATABASE_POOLER_URL ??
		process.env.PRODUCTION_DATABASE_URL ??
		"",
);
for (const key of ["sslmode", "sslrootcert", "sslcert", "sslkey"])
	url.searchParams.delete(key);
const client = new pg.Client({
	connectionString: url.href,
	ssl: { rejectUnauthorized: false },
});
await client.connect();
let maxConnections: number;
let others: number;
try {
	await client.query("begin read only");
	maxConnections = Number(
		(await client.query("show max_connections")).rows[0].max_connections,
	);
	// Every backend except Hyperdrive's own (Supavisor's sessions for it) and this one.
	const held = await client.query<{ n: string }>(
		`select count(*)::text as n from pg_stat_activity
		 where backend_type='client backend' and pid<>pg_backend_pid()
		 and application_name<>'Supavisor'`,
	);
	others = Number(held.rows[0]?.n ?? 0);
	await client.query("rollback");
} finally {
	await client.end();
}
const problem = hyperdriveConnectionLimitProblem({
	limit,
	maxConnections,
	otherConnections: others,
});
console.log(
	JSON.stringify({
		hyperdrive: NAME,
		current: config.origin_connection_limit ?? null,
		target: limit,
		maxConnections,
		otherClients: others,
		problem,
	}),
);
if (command === "plan") process.exit(0);
if (problem) throw new Error(problem);
if (!values["confirm-production"])
	throw new Error("apply changes production: pass --confirm-production.");
const response = await fetch(
	`${api}/accounts/${account}/hyperdrive/configs/${config.id}`,
	{
		method: "PATCH",
		headers,
		body: JSON.stringify({ origin_connection_limit: limit }),
	},
);
const answer = (await response.json()) as {
	success: boolean;
	result?: { origin_connection_limit?: number };
	errors?: unknown;
};
if (!answer.success)
	throw new Error(`Cloudflare refused: ${JSON.stringify(answer.errors)}`);
console.log(
	JSON.stringify({ applied: answer.result?.origin_connection_limit ?? null }),
);
