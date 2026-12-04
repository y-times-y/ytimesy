import { AsyncLocalStorage } from "node:async_hooks";

/**
 * A memo of pure database reads that lives for one web request and nothing
 * longer. A page render calls several server functions that each re-read the
 * same rows (a user's model connections, their chat's metadata); inside one
 * request those repeats share one query. Rules:
 *
 * - Never shared across requests or users: the store is entered once per
 *   request, and every key names its user (the caller builds it).
 * - Any statement that looks like a write, and any checked-out client (a
 *   transaction), empties the memo (guardedDatabase, database.ts), so a read
 *   after a write in the same request is read again. A read already in flight
 *   when the write starts is not shared with later callers.
 * - An entry also expires after MEMO_TTL_MS, so work that outlives its
 *   response (a turn started by a send) never reads old answers.
 * - Every caller gets its own copy: one that sorts or edits its result cannot
 *   change what the next caller sees.
 * - Outside a request (a job, a test) nothing is remembered.
 */
const MEMO_TTL_MS = 1_000;

type Entry = { readonly at: number; readonly value: Promise<unknown> };
const store = new AsyncLocalStorage<Map<string, Entry>>();

export function withRequestMemo<T>(run: () => T): T {
	return store.run(new Map(), run);
}

export function requestMemoActive() {
	return store.getStore() !== undefined;
}

export function requestMemo<T>(
	key: string,
	read: () => Promise<T>,
): Promise<T> {
	const memo = store.getStore();
	if (!memo) return read();
	const now = Date.now();
	let entry = memo.get(key);
	if (!entry || now - entry.at > MEMO_TTL_MS) {
		const created: Entry = { at: now, value: read() };
		entry = created;
		memo.set(key, created);
		// A failed read is not remembered.
		created.value.catch(() => {
			if (memo.get(key) === created) memo.delete(key);
		});
	}
	return entry.value.then((result) => structuredClone(result) as T);
}

/** Forget everything read so far in this request (a write may have changed it). */
export function invalidateRequestMemo() {
	store.getStore()?.clear();
}

/**
 * Runs a statement call: a write empties the memo before it starts and again
 * when it settles (a read begun between the two may have seen old rows).
 */
export function guardedStatement(
	statement: unknown,
	run: () => unknown,
): unknown {
	if (!sqlMayWrite(statement)) return run();
	invalidateRequestMemo();
	const result = run();
	if (result instanceof Promise) {
		const again = () => invalidateRequestMemo();
		result.then(again, again);
	}
	return result;
}

/** SQL that may change data: a keyword match is enough, a false positive only costs a re-read. */
const WRITE = /\b(insert|update|delete|truncate|merge|alter|drop|create)\b/i;

export function sqlMayWrite(statement: unknown) {
	const text =
		typeof statement === "string"
			? statement
			: typeof statement === "object" && statement !== null
				? String((statement as { text?: unknown }).text ?? "")
				: "";
	return WRITE.test(text);
}
