import pg from "pg";

/** The stack's cloud project, its chats on a cloud model as a new chat's record then is; undone by `undo`. */
export async function cloudProjectOn(
	context: { readonly databaseUrl: string },
	modelId: string,
) {
	const db = new pg.Client({ connectionString: context.databaseUrl });
	await db.connect();
	const { rows } = await db.query<{
		id: string;
		listed_model_id: string | null;
		harness: string;
		full_name: string;
	}>(
		`select s.id, s.listed_model_id, s.harness, p.full_name from agent_session s
		 join project p on p.id = s.project_id
		 where p.full_name like '%/%' and s.parent_session_id is null`,
	);
	await db.query(
		"update agent_session set listed_model_id=$1, harness='api' where id::text = any($2)",
		[modelId, rows.map((row) => row.id)],
	);
	// A Claude login for cloud chats: with one the server's view says "connected"
	// and its model counts. No cloud turn runs here, so its token is a stand-in.
	const { rows: added } = await db.query<{ user_id: string }>(
		`insert into claude_subscription(user_id,sealed_token,status,connected_at,updated_at)
		 select user_id,'e2e','connected',now(),now() from agent_session where id=$1
		 on conflict(user_id) do nothing returning user_id`,
		[rows[0]?.id],
	);
	return {
		db,
		repository: rows[0]?.full_name ?? "",
		undo: async () => {
			for (const row of rows)
				await db.query(
					"update agent_session set listed_model_id=$2, harness=$3 where id=$1",
					[row.id, row.listed_model_id, row.harness],
				);
			for (const row of added)
				await db.query("delete from claude_subscription where user_id=$1", [
					row.user_id,
				]);
			await db.end();
		},
	};
}
