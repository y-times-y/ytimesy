import {
	CUSTOMIZATION_SETTING,
	customizationEnabledFor,
	customizationMayBeOn,
} from "#/domain/customization-flag";
import {
	type ReplyRenderer,
	replyRenderersOf,
} from "#/domain/mod-reply-blocks";
import { database } from "./database";
import { readUserCustomizations } from "./user-customizations";

/**
 * The reply-block renderers of the person's running mods (the account's
 * copy, which every computer of theirs uploads), for the one line the agent
 * reads about them. None while the customization flag is off for the person
 * (domain/customization-flag.ts). Never fails a turn: an unreadable row is none.
 */
export async function replyRenderersForUser(
	userId: string,
): Promise<readonly ReplyRenderer[]> {
	try {
		const setting = process.env[CUSTOMIZATION_SETTING];
		if (!customizationMayBeOn(setting)) return [];
		if (!customizationEnabledFor(setting, null)) {
			const found = await database().query<{ email: string | null }>(
				"select email from auth_user where id=$1",
				[userId],
			);
			if (
				!customizationEnabledFor(setting, {
					id: userId,
					email: found.rows[0]?.email ?? null,
				})
			)
				return [];
		}
		return replyRenderersOf(await readUserCustomizations(userId));
	} catch {
		return [];
	}
}
