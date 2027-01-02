/**
 * Where new accounts stop: one row per account (short id, no email) and a
 * count per step, read from the database, so it needs no browser analytics
 * (a visitor who blocks them is still counted). Read-only.
 *
 *   DATABASE_URL=... [SUPABASE_CA_CERT=...] node --import tsx scripts/signup-funnel.ts [days=7]
 *
 * Steps, in order: signed up, connected GitHub, answered the training-data
 * question, connected a project, started a chat, sent a first turn.
 * Test accounts (@example.test) are left out.
 */
import pg from "pg";

const days = Math.max(1, Number(process.argv[2] ?? 7) || 7);
const url = process.env.DATABASE_URL;
if (!url)
	throw new Error("Set DATABASE_URL (a read-only connection is enough).");
const ca = process.env.SUPABASE_CA_CERT;
const client = new pg.Client({
	connectionString: url,
	ssl: ca ? { ca } : undefined,
});
await client.connect();
try {
	const { rows } = await client.query(
		`select left(u.id, 6) as account,
		        to_char(u."createdAt" at time zone 'America/Los_Angeles', 'MM-DD HH24:MI') as signed_up_pt,
		        exists (select 1 from github_connection g where g.user_id = u.id) as github,
		        exists (select 1 from training_consent c where c.user_id = u.id) as consent,
		        exists (select 1 from project p where p.user_id = u.id) as project,
		        exists (select 1 from agent_session s where s.user_id = u.id) as chat,
		        exists (select 1 from api_turn t where t.user_id = u.id) as turn
		   from auth_user u
		  where u."createdAt" > now() - $1::int * interval '1 day'
		    and u.email not like '%@example.test'
		  order by u."createdAt"`,
		[days],
	);
	const steps = ["github", "consent", "project", "chat", "turn"] as const;
	const yes = (value: boolean) => (value ? "yes" : "-");
	console.log(`New accounts in the last ${days} day(s): ${rows.length}`);
	console.log(
		["account", "signed up (PT)", ...steps]
			.map((name) => name.padEnd(14))
			.join(""),
	);
	for (const row of rows)
		console.log(
			[row.account, row.signed_up_pt, ...steps.map((step) => yes(row[step]))]
				.map((value) => String(value).padEnd(14))
				.join(""),
		);
	console.log(
		`Reached: ${steps.map((step) => `${step} ${rows.filter((row) => row[step]).length}`).join(", ")}`,
	);
} finally {
	await client.end();
}
