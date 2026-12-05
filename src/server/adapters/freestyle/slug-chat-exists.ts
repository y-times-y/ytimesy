import { database } from "../database";
import { sessionSlugMatch } from "./slug-sql";

export type SlugChatVerdict = "gone" | "elsewhere" | "keep";

/**
 * What a just-created chat machine's chat now wants of it:
 * - "gone": no chat row of that id exists any more (deleted while the machine
 *   was being made), so the machine would have no owner;
 * - "elsewhere": the chat exists but was placed on another provider (EC2) while
 *   the machine was being made, and its provider_ref does not name this machine,
 *   so nothing will ever adopt it;
 * - "keep": everything else, above all any doubt (not a chat slug, a database
 *   error, no answer, a chat still on Freestyle, a chat that names this machine).
 */
export async function chatOfSlugVerdict(
	slug: string,
	vmId?: string,
): Promise<SlugChatVerdict> {
	if (!/^ytimesy-ag-[0-9a-f]{16}(-r[0-9]+)?$/.test(slug)) return "keep";
	try {
		const result = await database().query<{
			present: boolean;
			elsewhere?: boolean | null;
		}>(
			`/* chatOfSlugVerdict */ select
			 exists(select 1 from agent_session s where ${sessionSlugMatch("$1", "s.id")}) as present,
			 exists(select 1 from agent_session s where ${sessionSlugMatch("$1", "s.id")}
			  and s.machine_provider is not null and s.machine_provider <> 'freestyle'
			  and s.provider_ref is distinct from $2::text) as elsewhere`,
			[slug, vmId ?? null],
		);
		const row = result.rows[0];
		if (row?.present === false) return "gone";
		if (row?.present === true && row.elsewhere === true) return "elsewhere";
		return "keep";
	} catch {
		return "keep";
	}
}
