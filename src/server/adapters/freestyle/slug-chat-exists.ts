import { database } from "../database";
import { sessionSlugMatch } from "./slug-sql";

/**
 * True only when `slug` is a chat machine's slug and no chat row of that id
 * exists any more: the chat was deleted while its machine was being made, so
 * the machine would have no owner. Anything unknown (not a chat slug, a
 * database error, no answer) is false: a machine is never discarded on doubt.
 */
export async function chatOfSlugIsGone(slug: string) {
	if (!/^ytimesy-ag-[0-9a-f]{16}(-r[0-9]+)?$/.test(slug)) return false;
	try {
		const result = await database().query<{ present: boolean }>(
			`/* chatOfSlugIsGone */ select exists(select 1 from agent_session s where ${sessionSlugMatch("$1", "s.id")}) as present`,
			[slug],
		);
		return result.rows[0]?.present === false;
	} catch {
		return false;
	}
}
