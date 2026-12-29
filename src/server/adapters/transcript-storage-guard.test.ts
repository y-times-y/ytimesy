import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

/**
 * CI guard for the storage guarantee (docs/transcript-storage.md): the
 * server may not gain a statement that rewrites a chat's whole
 * `agent_session.items` array, or that reads it whole, without being listed
 * here. The lists only shrink: as each stage moves a site to rows
 * (agent_session_append_items, the shared reader helper) its count is lowered
 * here, and a new site fails the build until it is justified in the list.
 */
const files = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return files(path);
		return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)
			? [path]
			: [];
	});

/** A statement that assigns `items` of agent_session to anything but itself. */
const WHOLE_REWRITE =
	/update agent_session\b[^`"]{0,400}?\bitems\s*=\s*(?!items\b)/gs;
/** A select of the whole column from agent_session (the row table is allowed). */
const WHOLE_READ =
	/select\b[^`"]{0,300}\bitems\b[^`"]{0,200}\bfrom agent_session\b(?!_item)/gs;

const count = (pattern: RegExp) => {
	const found: Record<string, number> = {};
	for (const file of files("src/server")) {
		const hits = (readFileSync(file, "utf8").match(pattern) ?? []).length;
		if (hits) found[file] = hits;
	}
	return found;
};

/**
 * Sites that still rewrite the whole column. Each builds the new array from
 * the effective chat (sessionItemsSql) or replaces it with a full value; the
 * mirror trigger then makes the rows equal to it. A send, a turn's progress,
 * checkpoints and finalize write rows instead and do not appear here at run
 * time.
 */
const REWRITES_ALLOWED: Record<string, number> = {
	// enqueue (a whole replacement), finalize and legacy progress and checkpoint (a turn whose row holds the whole array), replaced card, patched suggestion item
	"src/server/adapters/api-turns.ts": 4,
	"src/server/adapters/agent-sessions.ts": 2,
	// idle-chat writers (compare-and-set against the effective chat)
	"src/server/adapters/background-command-sessions.ts": 1,
	"src/server/adapters/conversation-recovery.ts": 1,
	"src/server/adapters/memory-settings.ts": 1,
	"src/server/adapters/subagents.ts": 1,
};

/**
 * Whole-column reads: the two left read through sessionItemsSql (the pattern
 * also matches the word "items" in a select-list alias).
 */
const READS_ALLOWED: Record<string, number> = {
	// The array's length (jsonb_array_length) while items_len is still null: once per chat, then stored.
	"src/server/adapters/api-turns.ts": 1,
	"src/server/adapters/memory-settings.ts": 1,
};

const within = (
	found: Record<string, number>,
	allowed: Record<string, number>,
) =>
	Object.entries(found).filter(([file, hits]) => hits > (allowed[file] ?? 0));

it("no new statement rewrites a chat's whole transcript array", () => {
	expect(within(count(WHOLE_REWRITE), REWRITES_ALLOWED)).toEqual([]);
});

it("no new statement reads a chat's whole transcript array", () => {
	expect(within(count(WHOLE_READ), READS_ALLOWED)).toEqual([]);
});

it("the lists are exact: a site that moved to rows is removed from them", () => {
	expect(within(REWRITES_ALLOWED, count(WHOLE_REWRITE))).toEqual([]);
	expect(within(READS_ALLOWED, count(WHOLE_READ))).toEqual([]);
});

/**
 * The array is only the chat's base (rows follow it, 20261130090000_*): a
 * statement that appends to or splices the bare column would put the new
 * item where a row already is. Whole-array writers build from the effective
 * chat (sessionItemsSql) or replace it with a full value.
 */
it("no statement appends to or splices the bare items column", () => {
	const bare =
		/\bitems\s*=\s*(?:coalesce\()?(?:\w+\.)?items\b\s*(?:,[^)]*\))?\s*\|\|/g;
	const found: string[] = [];
	for (const file of files("src/server"))
		for (const match of readFileSync(file, "utf8").matchAll(bare))
			found.push(`${file}: ${match[0].slice(0, 60)}`);
	expect(found).toEqual([]);
});

/**
 * A rewrite built from the effective chat reads the item rows as its
 * statement first saw them. If it then waits for the chat's row while a send
 * or a turn's write adds rows, the array lacks them and the mirror trigger
 * deletes them: a message or an answer is lost (lost-message-race.test.ts).
 * So it must refuse a chat that changed (sessionUnchangedSql) or one a turn
 * is running in, or add its item as a row instead (LOCKED_FOR_APPEND).
 */
it("every rewrite built from the chat refuses one that changed meanwhile", () => {
	const unprotected: string[] = [];
	let checked = 0;
	for (const file of files("src/server")) {
		const text = readFileSync(file, "utf8");
		for (const match of text.matchAll(
			/update agent_session\b(?:\s+\w+)?\s+set\b(?:[^`]|`(?=[^,)]*`\}))*?`/g,
		)) {
			const statement = match[0];
			if (!/\bitems\s*=\s*(?!items\b)/.test(statement)) continue;
			if (!statement.includes("sessionItemsSql(")) continue;
			checked++;
			if (
				!statement.includes("sessionUnchangedSql(") &&
				!/turn_status is distinct from 'running'/.test(statement)
			)
				unprotected.push(`${file}: ${statement.slice(0, 80)}`);
		}
	}
	expect(unprotected).toEqual([]);
	expect(checked).toBeGreaterThanOrEqual(6);
});
