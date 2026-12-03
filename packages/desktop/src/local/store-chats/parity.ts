/**
 * The parity checker: does the local store agree with the server's copy of a
 * chat? Compares item count, ids and content hashes (a keyed hash of the
 * canonical JSON, so the server's key order does not matter) and checks the
 * local revisions are coherent. Reports counts only: never content.
 *
 * Phase 1 only. The store holds a chat from its first locally run turn (chats
 * from before are not migrated), so the comparison aligns the local items with
 * the server's list at the local copy's first item id.
 */
import type { ChatStore } from "./store.ts";

export type ServerItem = {
	readonly item: unknown;
	/** The server's revision for the row, when the source has it. */
	readonly rev?: number;
};

export type ParityReport = {
	readonly chatId: string;
	readonly ok: boolean;
	readonly serverItems: number;
	readonly localItems: number;
	/** The server item the local copy starts at (0: the whole chat is local). Null when it was not found. */
	readonly alignedAt: number | null;
	/** Server items from the aligned start that the local copy lacks. */
	readonly missingLocal: number;
	/** Local items past the server's end. */
	readonly extraLocal: number;
	readonly idMismatches: number;
	readonly contentMismatches: number;
	/** Local revisions that disagree with the server's order of change (only when the source gives revisions). */
	readonly revOrderViolations: number;
	/** The chat's local copy is marked incomplete (a local write failed). */
	readonly incomplete: boolean;
};

const idOf = (item: unknown) =>
	item && typeof item === "object" && "id" in item
		? String((item as { id: unknown }).id)
		: null;

/**
 * Compares the local copy with `server` (the chat's items in order, or, for a
 * turn's own read, the turn's items from its first). `allowServerAhead` lets a
 * running chat's server copy be longer without it counting as drift.
 */
export function compareChat(
	store: ChatStore,
	chatId: string,
	server: readonly ServerItem[],
	options: {
		readonly allowServerAhead?: boolean;
		/** `server` is one turn's items from this item: compare the local copy from there too. */
		readonly fromId?: string;
	} = {},
): ParityReport {
	let local = store.itemSummaries(chatId);
	if (options.fromId !== undefined) {
		const at = local.findIndex((row) => row.itemId === options.fromId);
		local = at < 0 ? [] : local.slice(at);
	}
	const incomplete =
		store.chats().find((chat) => chat.id === chatId)?.incomplete ?? false;
	let alignedAt: number | null = 0;
	if (local.length) {
		const firstId = local[0]?.itemId ?? null;
		const found = server.findIndex((entry) => idOf(entry.item) === firstId);
		alignedAt = found < 0 ? null : found;
	}
	let idMismatches = 0;
	let contentMismatches = 0;
	let missingLocal = 0;
	let extraLocal = 0;
	let revOrderViolations = 0;
	if (alignedAt === null) {
		idMismatches = local.length;
		missingLocal = server.length;
	} else {
		const compared = server.slice(alignedAt);
		const shared = Math.min(compared.length, local.length);
		for (let index = 0; index < shared; index++) {
			const entry = compared[index] as ServerItem;
			const row = local[index];
			if (!row) continue;
			if (idOf(entry.item) !== row.itemId) idMismatches++;
			else if (store.hashOf(entry.item) !== row.hash) contentMismatches++;
		}
		missingLocal = Math.max(0, compared.length - local.length);
		extraLocal = Math.max(0, local.length - compared.length);
		// Revisions are server-assigned, so they are not equal; the order in
		// which rows last changed must agree: sorted by the server's revision,
		// the local ones never go down.
		if (compared.every((entry) => typeof entry.rev === "number")) {
			const pairs = compared
				.slice(0, shared)
				.map((entry, index) => [entry.rev as number, local[index]?.rev ?? 0]);
			pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
			for (let index = 1; index < pairs.length; index++)
				if ((pairs[index]?.[1] ?? 0) < (pairs[index - 1]?.[1] ?? 0))
					revOrderViolations++;
		}
	}
	const serverAheadOk = options.allowServerAhead === true && !extraLocal;
	const ok =
		!incomplete &&
		alignedAt !== null &&
		idMismatches === 0 &&
		contentMismatches === 0 &&
		revOrderViolations === 0 &&
		extraLocal === 0 &&
		(missingLocal === 0 || serverAheadOk);
	return {
		chatId,
		ok,
		serverItems: server.length,
		localItems: local.length,
		alignedAt,
		missingLocal,
		extraLocal,
		idMismatches,
		contentMismatches,
		revOrderViolations,
		incomplete,
	};
}

/** Where a chat's server copy comes from (the development database, a fake edge in tests). */
export type ServerCopy = {
	items(chatId: string): Promise<readonly ServerItem[]>;
};

/** Fetches the server's copy, compares, and records the result in the store. */
export async function checkChat(
	store: ChatStore,
	chatId: string,
	source: ServerCopy,
	options: Parameters<typeof compareChat>[3] = {},
): Promise<ParityReport> {
	const report = compareChat(
		store,
		chatId,
		await source.items(chatId),
		options,
	);
	try {
		store.recordParity({
			chatId,
			ok: report.ok,
			serverItems: report.serverItems,
			localItems: report.localItems,
			mismatches:
				report.idMismatches +
				report.contentMismatches +
				report.missingLocal +
				report.extraLocal +
				report.revOrderViolations,
		});
	} catch {
		// The result is a convenience; the report is what the caller gets.
	}
	return report;
}

export type StoreCheck = {
	readonly integrity: string;
	readonly undecryptableChats: number;
	readonly chats: number;
	readonly incompleteChats: number;
	readonly interruptedChats: number;
	/** The latest parity result per chat. */
	readonly parityOk: number;
	readonly parityMismatch: number;
	readonly parityUnchecked: number;
	readonly ok: boolean;
};

/** The store's own health and the latest parity results: counts and OK/mismatch, no content, safe to show or write out. */
export function storeCheck(store: ChatStore): StoreCheck {
	const chats = store.chats();
	const results = new Map(store.parityResults().map((r) => [r.chatId, r]));
	const integrity = store.integrity();
	const undecryptableChats = store.undecryptable();
	const parityOk = chats.filter((c) => results.get(c.id)?.ok).length;
	const parityMismatch = chats.filter(
		(c) => results.has(c.id) && !results.get(c.id)?.ok,
	).length;
	const incompleteChats = chats.filter((c) => c.incomplete).length;
	return {
		integrity,
		undecryptableChats,
		chats: chats.length,
		incompleteChats,
		interruptedChats: chats.filter((c) => c.state === "interrupted").length,
		parityOk,
		parityMismatch,
		parityUnchecked: chats.length - parityOk - parityMismatch,
		ok:
			integrity === "ok" &&
			undecryptableChats === 0 &&
			incompleteChats === 0 &&
			parityMismatch === 0,
	};
}

/** The check as the lines the Diagnostics menu shows: counts and OK or mismatch, never content. */
export function describeStoreCheck(check: StoreCheck) {
	return [
		`Result: ${check.ok ? "OK" : "needs attention"}`,
		`Chats: ${check.chats}`,
		`Integrity: ${check.integrity}`,
		`Records that did not open: ${check.undecryptableChats}`,
		`Incomplete copies: ${check.incompleteChats}`,
		`Interrupted chats: ${check.interruptedChats}`,
		`Compared with the server: ${check.parityOk} OK, ${check.parityMismatch} mismatch, ${check.parityUnchecked} not yet checked`,
	].join("\n");
}
