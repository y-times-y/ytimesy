import {
	type ReplyRenderer,
	replyRenderersOf,
} from "#/domain/mod-reply-blocks";
import { readUserCustomizations } from "./user-customizations";

/**
 * The reply-block renderers of the person's running mods (the account's
 * copy, which every computer of theirs uploads), for the one line the agent
 * reads about them. Never fails a turn: an unreadable row is none.
 */
export async function replyRenderersForUser(
	userId: string,
): Promise<readonly ReplyRenderer[]> {
	try {
		return replyRenderersOf(await readUserCustomizations(userId));
	} catch {
		return [];
	}
}
