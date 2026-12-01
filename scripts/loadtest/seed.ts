// Seeds the scratch database with synthetic users and chats of production
// size. Chats are built inside Postgres (generate_series), so a 13 MB chat
// costs no client memory; the migrations' own triggers fill agent_session_item,
// conversation_delivery and the revision counters exactly as a real insert does.
import pg from "pg";
import { ITEM_BYTES, type Rng, userChatSizes } from "./workload";

export type SeededChat = { readonly id: string; readonly items: number };
export type SeededUser = {
	readonly id: string;
	readonly projectId: string;
	readonly connectionId: string;
	readonly revision: string;
	readonly chats: readonly SeededChat[];
};

export type SeedOptions = {
	readonly users: number;
	readonly chatsPerUser: number;
	/** Multiplies every chat's item count (1: production sizes). */
	readonly itemScale: number;
	readonly rng: Rng;
};

const uuid = (rng: Rng) => {
	const hex = Array.from({ length: 32 }, () =>
		Math.floor(rng() * 16).toString(16),
	).join("");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

const FILLER_FUNCTION = `
create or replace function loadtest_filler(seed bigint, bytes int) returns text
language sql immutable as $$
  select left((select string_agg(md5(seed::text || ':' || g::text), '') from generate_series(1, bytes / 32 + 1) g), bytes)
$$;`;

/** One chat's items array: the same 50-item pattern as workload.itemKindAt. */
const itemsSql = (count: string, base: string) => `
select jsonb_agg(
  case
    when n % 10 = 0 then jsonb_build_object('kind','userMessage','id','i'||n,'text',loadtest_filler(${base} + n, ${ITEM_BYTES.userMessage}))
    when n % 50 = 7 then jsonb_build_object('kind','dynamicToolCall','id','i'||n,'tool','canvas','status','completed','input',loadtest_filler(${base} + n, ${ITEM_BYTES.canvas}))
    when n % 2 = 1 then jsonb_build_object('kind','dynamicToolCall','id','i'||n,'tool','bash','status','completed','input','ls','output',loadtest_filler(${base} + n, ${ITEM_BYTES.dynamicToolCall}))
    else jsonb_build_object('kind','agentMessage','id','i'||n,'text',loadtest_filler(${base} + n, ${ITEM_BYTES.agentMessage}))
  end order by n)
from generate_series(0, ${count}::int - 1) n`;

export async function seed(url: string, options: SeedOptions) {
	const client = new pg.Client({ connectionString: url });
	await client.connect();
	const users: SeededUser[] = [];
	try {
		await client.query(FILLER_FUNCTION);
		for (let index = 0; index < options.users; index++) {
			const id = `lt-user-${index}`;
			const projectId = uuid(options.rng);
			const workspaceId = uuid(options.rng);
			const connectionId = uuid(options.rng);
			const revision = uuid(options.rng);
			await client.query(
				`insert into auth_user(id,name,email,"emailVerified") values($1,$1,$1||'@loadtest.invalid',true)`,
				[id],
			);
			await client.query(
				`insert into project(id,user_id,repository_id,installation_id,full_name,branch) values($1,$2,$3,$3,$4,'main')`,
				[projectId, id, 1_000_000 + index, `loadtest/repo-${index}`],
			);
			await client.query(
				`insert into workspace(id,user_id,project_id,status) values($1,$2,$3,'ready')`,
				[workspaceId, id, projectId],
			);
			await client.query(
				`insert into model_connection(id,user_id,provider,label,base_url,sealed_credential,revision)
				 values($1,$2,'openai','loadtest','https://api.invalid/v1','sealed',$3)`,
				[connectionId, id, revision],
			);
			const sizes = userChatSizes(
				options.rng,
				options.chatsPerUser,
				options.itemScale,
			);
			const chats: SeededChat[] = [];
			for (const [position, items] of sizes.entries()) {
				const chatId = uuid(options.rng);
				await client.query(
					`insert into agent_session(id,user_id,project_id,workspace_id,harness,status,title,items,listed_model_id,updated_at)
					 select $1,$2,$3,$4,'api','ready',$5,coalesce((${itemsSql("$6", "$7::bigint")}),'[]'::jsonb),'loadtest-model', now() - ($8::int * interval '1 minute')`,
					[
						chatId,
						id,
						projectId,
						workspaceId,
						`Chat ${position}`,
						items,
						index * 100_003 + position * 7_919,
						position * 30,
					],
				);
				chats.push({ id: chatId, items });
			}
			users.push({ id, projectId, connectionId, revision, chats });
		}
		await client.query("analyze");
		await client.query("checkpoint");
	} finally {
		await client.end();
	}
	return users;
}
