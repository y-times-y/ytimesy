import pg from "pg";
import type { E2eContext } from "./harness";

/**
 * Runs `body` with the signed-in person's "Ask before using a paid key" off:
 * their agent may then use any model of the fake key without a question. The
 * journeys of a run share that person, so the setting is put back.
 */
export async function withoutPaidKeyQuestions(
	context: E2eContext,
	body: () => Promise<void>,
) {
	const run = async (sql: string) => {
		const client = new pg.Client({ connectionString: context.databaseUrl });
		await client.connect();
		try {
			await client.query(sql);
		} finally {
			await client.end().catch(() => undefined);
		}
	};
	// The signed-in person is the one with the stack's threads (E2eContext).
	const person =
		"(select user_id from agent_session order by created_at limit 1)";
	await run(
		`insert into model_failover_preference(user_id,ask_before_paid) values (${person},false)
		 on conflict (user_id) do update set ask_before_paid=false`,
	);
	try {
		await body();
	} finally {
		await run(
			`update model_failover_preference set ask_before_paid=true where user_id=${person}`,
		);
	}
}
