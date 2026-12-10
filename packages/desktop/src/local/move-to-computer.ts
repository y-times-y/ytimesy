import type { SessionItem } from "../../../../src/domain/session-item.ts";
import type {
	DeviceMoveAnswer,
	DeviceMoveRequest,
} from "../../../../src/domain/turn-box-protocol.ts";
import type { ChatStore } from "./store-chats/store.ts";

/**
 * Move to computer for a local-only user (docs/design/local-only-chats.md,
 * 4.6): the cloud chat is read as its owner (this computer's own identity), the
 * local copy is written whole, and ONLY THEN is the cloud chat deleted. A
 * failure before the local write changes nothing anywhere; a failed delete
 * leaves both copies and says so, so nothing is ever lost on the way.
 */

/** A chat longer than this is not copied by this path (a server that never stops sending pages is cut off). */
const MAX_ITEMS = 100_000;

export type MoveToComputerResult =
	| {
			readonly ok: true;
			readonly items: number;
			readonly branch: string | null;
			/** The local copy is written but the cloud copy could not be deleted yet: both exist. */
			readonly cloudCopyKept?: true;
			readonly message?: string;
	  }
	| { readonly ok: false; readonly message: string };

export async function moveCloudChatToComputer(input: {
	readonly client: {
		move(request: DeviceMoveRequest): Promise<DeviceMoveAnswer>;
	};
	readonly store: Pick<ChatStore, "adoptCloudChat">;
	readonly chatId: string;
	/** The folder on this computer the chat will work in (already allowed). */
	readonly folder: string;
}): Promise<MoveToComputerResult> {
	const items: SessionItem[] = [];
	let title: string | null = null;
	let branch: string | null = null;
	let total = Number.POSITIVE_INFINITY;
	// 1. Read the whole cloud chat, page by page. Nothing is written yet.
	while (items.length < total) {
		let page: DeviceMoveAnswer;
		try {
			page = await input.client.move({
				op: "read",
				chatId: input.chatId,
				from: items.length,
			});
		} catch {
			return {
				ok: false,
				message:
					"ytimesy could not reach the server to read the chat. Nothing was changed.",
			};
		}
		if (!page.ok) return { ok: false, message: page.message };
		const rows = (page.items ?? []) as { position: number; item: unknown }[];
		total = Number(page.total ?? 0);
		title = typeof page.title === "string" ? page.title : title;
		branch = typeof page.branch === "string" ? page.branch : branch;
		if (total > MAX_ITEMS || (rows.length === 0 && items.length < total))
			return {
				ok: false,
				message: "This chat is too long to move here. Nothing was changed.",
			};
		for (const row of rows) items.push(row.item as SessionItem);
	}
	// 2. The local copy, whole, in one transaction. A chat already here stays as it is.
	let written = false;
	try {
		written = input.store.adoptCloudChat({
			chatId: input.chatId,
			title,
			folder: input.folder,
			branch,
			items,
		});
	} catch {
		return {
			ok: false,
			message:
				"ytimesy could not write the chat on this computer. The cloud copy was kept.",
		};
	}
	if (!written)
		return {
			ok: false,
			message:
				"This computer already has a chat with that id. Nothing was changed.",
		};
	// 3. The cloud copy goes last.
	try {
		const gone = await input.client.move({
			op: "delete",
			chatId: input.chatId,
		});
		if (!gone.ok)
			return {
				ok: true,
				items: items.length,
				branch,
				cloudCopyKept: true,
				message: gone.message,
			};
	} catch {
		return {
			ok: true,
			items: items.length,
			branch,
			cloudCopyKept: true,
			message: "The cloud copy could not be deleted yet.",
		};
	}
	return { ok: true, items: items.length, branch };
}
