// What one turn's own writes cost on a chat of 10, 1,000 or 100,000 items:
// WAL bytes and wall time of enqueue (a send), claim, checkpoint, progress and
// finalize, and the recovery point a send records. The REAL adapter functions
// against a local Docker Postgres with every real migration; nothing else is
// touched (the URL is always 127.0.0.1, it never reads DATABASE_URL).
//
//   node --import tsx scripts/loadtest/turn-cost.ts [--sizes 10,1000,100000] [--rounds 5]
//
// The invariant (docs/transcript-storage.md): these costs are O(the turn's own
// data), independent of the chat's length. The table at the end prints the
// median per operation and size, so a cost that grows with the chat is visible
// at a glance; with `--assert` the process exits 1 when one does.
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelMessage } from "ai";
import pg from "pg";
import { createMeteredPool, installAsProcessDatabase } from "./metered-pool";
import { Recorder } from "./metrics";
import { applyMigrations, dockerAvailable, startPostgres } from "./postgres";

const argument = (name: string, fallback: string) => {
	const at = process.argv.indexOf(`--${name}`);
	return at >= 0 ? (process.argv[at + 1] ?? fallback) : fallback;
};
const SIZES = argument("sizes", "10,1000,100000").split(",").map(Number);
const ROUNDS = Number(argument("rounds", "5"));
const ASSERT = process.argv.includes("--assert");
// The model history of a chat is about one message per ten items, 400 bytes each.
const messagesOf = (items: number) => Math.max(2, Math.floor(items / 10));
const message = (n: number): ModelMessage =>
	({
		role: n % 2 ? "assistant" : "user",
		content: [
			{ type: "text", text: `m${n} ${randomBytes(200).toString("hex")}` },
		],
	}) as ModelMessage;

const median = (values: number[]) =>
	[...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

async function main() {
	if (!dockerAvailable()) throw new Error("Docker is not available.");
	const container = await startPostgres({
		name: "ytimesy-turncost-db",
		port: 55442,
		cpus: 2,
		memory: "2g",
	});
	try {
		const { url } = await applyMigrations(
			container.url,
			process.cwd(),
			"turncost",
		);
		process.env.YTIMESY_TRANSCRIPT_TAIL ??= "all";
		process.env.YTIMESY_EVALUATION_CHECKPOINT_DIR = mkdtempSync(
			join(tmpdir(), "ytimesy-turncost-"),
		);
		process.env.YTIMESY_HARNESS_EVALUATION_ENABLED = "1";
		process.env.BETTER_AUTH_SECRET = randomBytes(32).toString("hex");
		process.env.TOKEN_VAULT_KEY = randomBytes(32).toString("hex");
		process.env.YTIMESY_MODEL_EXECUTION_TARGET = "durable-object";
		const admin = new pg.Client({ connectionString: url });
		await admin.connect();
		await admin.query("create extension if not exists pg_stat_statements");
		const metered = createMeteredPool({
			url,
			max: 4,
			statements: new Recorder(),
		});
		installAsProcessDatabase(metered.pool);
		const turns = await import("../../src/server/adapters/api-turns");

		const userId = "tc-user";
		const projectId = randomUUID();
		const connectionId = randomUUID();
		const revision = randomUUID();
		await admin.query(
			`insert into auth_user(id,name,email,"emailVerified") values($1,$1,$1||'@turncost.invalid',true)`,
			[userId],
		);
		await admin.query(
			`insert into project(id,user_id,repository_id,installation_id,full_name,branch) values($1,$2,1,1,'turncost/repo','main')`,
			[projectId, userId],
		);
		const workspaceId = randomUUID();
		await admin.query(
			`insert into workspace(id,user_id,project_id,status) values($1,$2,$3,'ready')`,
			[workspaceId, userId, projectId],
		);
		await admin.query(
			`insert into model_connection(id,user_id,provider,label,base_url,sealed_credential,revision) values($1,$2,'openai','turncost','https://api.invalid/v1','sealed',$3)`,
			[connectionId, userId, revision],
		);
		const lsn = async () =>
			Number(
				(
					await admin.query<{ n: string }>(
						"select (pg_current_wal_lsn() - '0/0'::pg_lsn)::text n",
					)
				).rows[0].n,
			);

		type Cost = { wal: number[]; ms: number[]; server: number[] };
		const costs = new Map<string, Cost>();
		const measure = async <T>(
			size: number,
			kind: string,
			run: () => Promise<T>,
		) => {
			await admin.query("select pg_stat_statements_reset()");
			const before = await lsn();
			const started = performance.now();
			const value = await run();
			const ms = performance.now() - started;
			const wal = (await lsn()) - before;
			// The time the database itself spent on the operation's statements
			// (the client's time includes its JSON work and a loaded machine).
			const server = Number(
				(
					await admin.query<{ ms: string }>(
						"select coalesce(sum(total_exec_time),0)::text as ms from pg_stat_statements where dbid=(select oid from pg_database where datname=current_database()) and query not ilike '%pg_stat_statements%' and query not ilike '%pg_current_wal_lsn%'",
					)
				).rows[0].ms,
			);
			if (process.argv.includes("--statements") && size === SIZES.at(-1))
				for (const row of (
					await admin.query<{ q: string; ms: string }>(
						"select left(regexp_replace(query,'\\s+',' ','g'),110) as q, total_exec_time::text as ms from pg_stat_statements where dbid=(select oid from pg_database where datname=current_database()) and query not ilike '%pg_stat_statements%' and query not ilike '%pg_current_wal_lsn%' order by total_exec_time desc limit 2",
					)
				).rows)
					console.log(`  ${kind}: ${Number(row.ms).toFixed(1)} ms  ${row.q}`);
			const key = `${kind}@${size}`;
			const cost = costs.get(key) ?? { wal: [], ms: [], server: [] };
			cost.wal.push(wal);
			cost.ms.push(ms);
			cost.server.push(server);
			costs.set(key, cost);
			return value;
		};

		for (const size of SIZES) {
			const chat = randomUUID();
			process.stdout.write(`seeding a chat of ${size} items ...\n`);
			await admin.query(
				`insert into agent_session(id,user_id,project_id,workspace_id,harness,status,title,items,listed_model_id)
				 select $1,$2,$3,$5,'api','ready','turncost',
				  coalesce((select jsonb_agg(case when n%10=0 then jsonb_build_object('kind','userMessage','id','i'||n,'text',md5(n||'a')||md5(n||'b')||md5(n||'c')||md5(n||'d')||md5(n||'e'))
				   else jsonb_build_object('kind','agentMessage','id','i'||n,'text',md5(n||'a')||md5(n||'b')||md5(n||'c')||md5(n||'d')||md5(n||'e')) end order by n) from generate_series(0,$4::int-1) n),'[]'::jsonb),'turncost-model'`,
				[chat, userId, projectId, size, workspaceId],
			);
			let messages: ModelMessage[] = Array.from(
				{ length: messagesOf(size) },
				(_, n) => message(n),
			);
			await admin.query("checkpoint");
			let own: Record<string, unknown>[] = [];
			for (let round = 1; round <= ROUNDS; round++) {
				const first = {
					kind: "userMessage",
					id: `c${size}-r${round}-u`,
					text: `question ${round}`,
				};
				const history =
					round > 1
						? await turns.previousTurnHistory(
								userId,
								chat,
								"turncost-model",
								revision,
							)
						: null;
				const base = history?.base;
				const sent = [...messages, message(1_000_000 + round)];
				await measure(size, "enqueue", () =>
					turns.enqueueApiTurn({
						sessionId: chat,
						userId,
						connectionId,
						revision,
						modelId: "turncost-model",
						routeId: "turncost-route",
						messages: base ? [message(1_000_000 + round)] : sent,
						items: [],
						appendItems: [first as never],
						idempotencyKey: randomUUID(),
						...(base ? { base } : {}),
					}),
				);
				messages = sent;
				const turn = await turns.claimApiTurn(2, 100, "durable-object", chat);
				if (!turn) throw new Error("The turn was not claimed.");
				const running = {
					...turn,
					items: [],
					items_from: first.id,
				} as never;
				own = [first];
				for (let step = 1; step <= 3; step++) {
					own = [
						...own,
						{
							kind: "agentMessage",
							id: `c${size}-r${round}-a${step}`,
							text: `answer ${randomBytes(100).toString("hex")}`,
						},
					];
					await measure(size, "progress", () =>
						turns.publishApiTurnProgress(running, own as never),
					);
					messages = [...messages, message(2_000_000 + round * 10 + step)];
					await measure(size, "checkpoint", () =>
						turns.checkpointApiTurn(running, messages, own as never),
					);
				}
				await measure(size, "finalize", () =>
					turns.finalizeApiTurn(running, "completed", own as never, messages),
				);
			}
		}

		// Concurrent writers on one chat: the turn's progress and checkpoints from
		// four connections at once, with a queue-style touch of the chat between
		// them. The chat row's lock serializes them; the rows must end equal to
		// the chat, contiguous, with revisions never ahead of the chat's.
		{
			const chat = randomUUID();
			await admin.query(
				`insert into agent_session(id,user_id,project_id,workspace_id,harness,status,title,items,listed_model_id)
				 select $1,$2,$3,$4,'api','ready','race',
				  (select jsonb_agg(jsonb_build_object('kind','agentMessage','id','r'||n,'text','x'||n) order by n) from generate_series(0,199) n),'turncost-model'`,
				[chat, userId, projectId, workspaceId],
			);
			const first = { kind: "userMessage", id: "race-u", text: "go" };
			await turns.enqueueApiTurn({
				sessionId: chat,
				userId,
				connectionId,
				revision,
				modelId: "turncost-model",
				routeId: "turncost-route",
				messages: [message(1)],
				items: [],
				appendItems: [first as never],
				idempotencyKey: randomUUID(),
			});
			const turn = await turns.claimApiTurn(2, 100, "durable-object", chat);
			if (!turn) throw new Error("The race turn was not claimed.");
			const running = { ...turn, items: [], items_from: first.id } as never;
			const writers = Array.from({ length: 24 }, (_, index) => {
				const own = [
					first,
					...Array.from({ length: 1 + (index % 6) }, (_, n) => ({
						kind: "agentMessage",
						id: `race-a${n}`,
						text: `v${index}`,
					})),
				];
				if (index % 4 === 0)
					return turns.checkpointApiTurn(
						running,
						[message(1), message(2)],
						own as never,
					);
				if (index % 4 === 1)
					return admin.query(
						"update agent_session set items=items where id=$1",
						[chat],
					);
				return turns.publishApiTurnProgress(running, own as never);
			});
			await Promise.all(writers);
			const check = await admin.query<{
				ok: boolean;
				effective: number;
				max_rev: string;
				rev: string;
			}>(
				`select (select jsonb_agg(item->>'id' order by position) from agent_session_item where session_id=$1)
				  = (select jsonb_agg(e->>'id') from jsonb_array_elements(agent_session_effective_items(s)) e) as ok,
				 jsonb_array_length(agent_session_effective_items(s)) as effective,
				 (select max(rev) from agent_session_item where session_id=$1)::text as max_rev, s.items_rev::text as rev
				 from agent_session s where s.id=$1`,
				[chat],
			);
			const contiguous = await admin.query<{ gaps: string }>(
				"select (count(*) - (max(position)+1))::text as gaps from agent_session_item where session_id=$1",
				[chat],
			);
			const row = check.rows[0];
			const sound =
				row.ok &&
				Number(row.max_rev) <= Number(row.rev) &&
				Number(contiguous.rows[0].gaps) === 0;
			console.log(
				`Concurrent writers: rows ${sound ? "equal the chat, contiguous, revisions in order" : "DISAGREE WITH THE CHAT"} (${row.effective} items, revision ${row.rev})`,
			);
			if (!sound) process.exitCode = 1;
		}

		const operations = ["enqueue", "progress", "checkpoint", "finalize"];
		const lines = [
			`| operation | ${SIZES.map((size) => `${size} items: WAL KB / database ms (client ms)`).join(" | ")} |`,
			`| --- | ${SIZES.map(() => "---:").join(" | ")} |`,
		];
		const grows: string[] = [];
		for (const operation of operations) {
			const cells = SIZES.map((size) => {
				const cost = costs.get(`${operation}@${size}`);
				return cost
					? `${(median(cost.wal) / 1024).toFixed(1)} / ${median(cost.server).toFixed(1)} (${median(cost.ms).toFixed(0)})`
					: "-";
			});
			lines.push(`| ${operation} | ${cells.join(" | ")} |`);
			const first = costs.get(`${operation}@${SIZES[0]}`);
			const last = costs.get(`${operation}@${SIZES.at(-1)}`);
			if (first && last && median(last.wal) > median(first.wal) * 3 + 8_192)
				grows.push(
					`${operation}: ${(median(first.wal) / 1024).toFixed(1)} KB to ${(median(last.wal) / 1024).toFixed(1)} KB of WAL`,
				);
		}
		console.log(`\n${lines.join("\n")}\n`);
		console.log(
			grows.length
				? `GROWS WITH THE CHAT: ${grows.join("; ")}`
				: "Every write is independent of the chat's length.",
		);
		await admin.end();
		await metered.pool.end();
		if (ASSERT && grows.length) process.exitCode = 1;
	} finally {
		container.stop();
	}
}

main().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
