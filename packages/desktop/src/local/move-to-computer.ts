import type { SessionItem } from "../../../../src/domain/session-item.ts";
import type {
	DeviceMoveAnswer,
	DeviceMoveRequest,
} from "../../../../src/domain/turn-box-protocol.ts";
import type { AdoptedCloudChat, ChatStore } from "./store-chats/store.ts";

/**
 * Move to computer for a local-only user (docs/design/local-only-chats.md,
 * 4.6). In order: the cloud chat is read whole as its owner, its branch is
 * brought into the chat's worktree (only ever forward), the local copy is
 * written in one transaction, and only then the server is asked to let the chat
 * go. Until it answers yes the chat is the cloud's, so a stop anywhere leaves
 * one usable chat; a copy whose answer never came is finished later
 * (finishReturns) at the revision it was read.
 */

/** A chat longer than this is not copied by this path (a server that never stops sending pages is cut off). */
const MAX_ITEMS = 100_000;

type Client = {
	move(request: DeviceMoveRequest): Promise<DeviceMoveAnswer>;
};

export type MoveToComputerResult =
	| {
			readonly ok: true;
			readonly items: number;
			readonly branch: string | null;
			/** This computer's old copy held something the cloud did not: it is this chat now. */
			readonly keptAside?: string;
	  }
	| { readonly ok: false; readonly message: string };

const stays = (message: string): MoveToComputerResult => ({
	ok: false,
	message,
});

const NOT_TAKEN: Record<
	Extract<AdoptedCloudChat, { written: false }>["reason"],
	string
> = {
	here: "This computer already has this chat. Nothing was changed.",
	unsent:
		"The end of this chat is still on its way to the cloud. Try again in a moment.",
	waiting:
		"A message of this chat is waiting on this computer. Send or remove it first.",
};

export async function moveCloudChatToComputer(input: {
	readonly client: Client;
	readonly store: Pick<ChatStore, "adoptCloudChat" | "settleReturn">;
	/** Brings the chat's cloud branch into its worktree here; throws with the person's message when it cannot without losing work. */
	readonly bringBranch: (branch: string) => Promise<{ branch: string }>;
	/** Claude Code's own saved session of the chat knows nothing of what the cloud added. */
	readonly forgetSession: () => void;
	readonly chatId: string;
	/** The folder on this computer the chat will work in (already allowed). */
	readonly folder: string;
}): Promise<MoveToComputerResult> {
	const { client, store, chatId } = input;
	const items: SessionItem[] = [];
	let title: string | null = null;
	let branch: string | null = null;
	let rev: string | null = null;
	let total = Number.POSITIVE_INFINITY;
	// 1. Read the whole cloud chat, page by page. Nothing is written yet.
	while (items.length < total) {
		let page: DeviceMoveAnswer;
		try {
			page = await client.move({ op: "read", chatId, from: items.length });
		} catch {
			return stays(
				"ytimesy could not reach the server to read the chat. Nothing was changed.",
			);
		}
		if (!page.ok) return stays(page.message);
		if (typeof page.rev !== "string")
			return stays("The server cannot move chats here yet. Try again later.");
		if (rev !== null && page.rev !== rev)
			return stays(
				"The chat changed in the cloud while it was moving. It stays there. Try again.",
			);
		rev = page.rev;
		const rows = (page.items ?? []) as { position: number; item: unknown }[];
		total = Number(page.total ?? 0);
		title = typeof page.title === "string" ? page.title : title;
		branch = typeof page.branch === "string" ? page.branch : branch;
		if (total > MAX_ITEMS || (rows.length === 0 && items.length < total))
			return stays("This chat is too long to move here. Nothing was changed.");
		for (const row of rows) items.push(row.item as SessionItem);
	}
	if (rev === null) return stays("This chat has nothing to move yet.");
	// 2. Its files. A worktree only moves forward, so a move that stops after this lost nothing.
	if (branch) {
		try {
			branch = (await input.bringBranch(branch)).branch;
		} catch (error) {
			return stays(
				error instanceof Error && error.message
					? error.message
					: "The chat's branch could not be brought to this computer.",
			);
		}
	}
	// 3. The local copy, whole, in one transaction. The chat is still the cloud's.
	let adopted: AdoptedCloudChat;
	try {
		adopted = store.adoptCloudChat({
			chatId,
			title,
			folder: input.folder,
			branch,
			items,
			rev,
		});
	} catch {
		return stays(
			"ytimesy could not write the chat on this computer. It stays in the cloud.",
		);
	}
	if (!adopted.written) return stays(NOT_TAKEN[adopted.reason]);
	if (adopted.cloudAdded) input.forgetSession();
	// 4. The server lets the chat go, or it stays the cloud's.
	let answer: DeviceMoveAnswer;
	try {
		answer = await client.move({ op: "return", chatId, rev });
	} catch {
		return stays(
			"ytimesy could not reach the server. The move finishes by itself once it can.",
		);
	}
	store.settleReturn(chatId, answer.ok);
	if (!answer.ok) return stays(answer.message);
	return {
		ok: true,
		items: items.length,
		branch,
		...(adopted.keptAside ? { keptAside: adopted.keptAside } : {}),
	};
}

/**
 * Finishes moves the app or the network stopped between the copy and the
 * server's answer. The server answers a repeat the same, and refuses when the
 * chat went on in the cloud: it stays there then. Never throws.
 */
export async function finishReturns(input: {
	readonly client: Client;
	readonly store: Pick<ChatStore, "returningChats" | "settleReturn">;
	/** The stop may have come before the move could do this (moveCloudChatToComputer). */
	readonly forgetSession: (chatId: string) => void;
}) {
	for (const { chatId, rev } of input.store.returningChats()) {
		try {
			const answer = await input.client.move({ op: "return", chatId, rev });
			if (answer.ok) {
				input.forgetSession(chatId);
				input.store.settleReturn(chatId, true);
			} else if (answer.code === "changed" || answer.code === "not-found")
				input.store.settleReturn(chatId, false);
		} catch {
			// Offline: tried again.
		}
	}
}
