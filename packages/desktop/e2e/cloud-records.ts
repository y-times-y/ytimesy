/** The account's cloud chats on one login or another (journeys about chats on this computer beside them). */
import { randomUUID } from "node:crypto";
import { connectChatGptPlan } from "./cloud-plan";
import type { E2eContext } from "./harness";
import type { Server } from "./move";

type Undo = () => Promise<void>;

/** What the account's cloud chats run on, and so the server's empty chat behind a new local one. */
export const RECORDS = {
	"an API key": {
		harness: "api",
		async connect(server: Server, userId: string, _: E2eContext) {
			const id = randomUUID();
			await server.client.query(
				`insert into model_connection(id,user_id,provider,label,base_url,sealed_credential,models,revision)
				 values($1,$2,'openai','OpenAI','https://api.openai.com/v1','e2e',$3::jsonb,$4)`,
				[
					id,
					userId,
					JSON.stringify([{ id: "gpt-6.2-sol", label: "GPT-6.2 Sol" }]),
					randomUUID(),
				],
			);
			return {
				model: `api/${id}/gpt-6.2-sol`,
				undo: async () => {
					await server.client.query(
						"delete from model_connection where id=$1",
						[id],
					);
				},
			};
		},
	},
	"a ChatGPT plan": {
		harness: "codex",
		async connect(_: Server, __: string, context: E2eContext) {
			const model = "gpt-6.1-terra";
			return { model, undo: await connectChatGptPlan(context, model) };
		},
	},
	"a Claude login": {
		harness: "api",
		async connect(server: Server, userId: string, _: E2eContext) {
			const { rowCount } = await server.client.query(
				`insert into claude_subscription(user_id,sealed_token,status,connected_at,updated_at)
				 values($1,'e2e','connected',now(),now()) on conflict(user_id) do nothing`,
				[userId],
			);
			return {
				model: "claude-code/claude-opus-5-6",
				undo: async () => {
					if (rowCount)
						await server.client.query(
							"delete from claude_subscription where user_id=$1",
							[userId],
						);
				},
			};
		},
	},
	"nothing connected": {
		harness: "api",
		async connect(_: Server, __: string, ___: E2eContext) {
			return { model: "gpt-6.2-sol", undo: async () => undefined };
		},
	},
} as const;

/** The stack's cloud chats put on that login, as an account that uses it has them. */
export async function cloudChatsOn(
	server: Server,
	record: (typeof RECORDS)[keyof typeof RECORDS],
	context: E2eContext,
): Promise<{ readonly cloudChat: string; readonly undo: Undo }> {
	const { rows } = await server.client.query<{
		id: string;
		user_id: string;
		harness: string;
		listed_model_id: string | null;
	}>(
		`select s.id, s.user_id, s.harness, s.listed_model_id from agent_session s
		 join project p on p.id = s.project_id
		 where p.full_name like '%/%' and s.parent_session_id is null
		 order by s.created_at`,
	);
	const { model, undo } = await record.connect(
		server,
		rows[0]?.user_id as string,
		context,
	);
	await server.client.query(
		"update agent_session set harness=$1, listed_model_id=$2 where id::text = any($3)",
		[record.harness, model, rows.map((row) => row.id)],
	);
	return {
		cloudChat: rows[0]?.id as string,
		undo: async () => {
			for (const row of rows)
				await server.client.query(
					"update agent_session set harness=$2, listed_model_id=$3 where id=$1",
					[row.id, row.harness, row.listed_model_id],
				);
			await undo();
		},
	};
}
