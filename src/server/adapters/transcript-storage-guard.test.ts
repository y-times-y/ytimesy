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
	// enqueue (a whole replacement), finalize and legacy progress and checkpoint (a turn whose row holds the whole array), replaced card, patched suggestion item, the stale-turn sweeps
	"src/server/adapters/api-turns.ts": 6,
	"src/server/adapters/agent-sessions.ts": 2,
	// idle-chat writers (compare-and-set against the effective chat)
	"src/server/adapters/background-command-sessions.ts": 1,
	"src/server/adapters/conversation-recovery.ts": 1,
	// a chat back from a computer: its array is emptied once every item of it is staged, the whole history follows as rows
	"src/server/adapters/device-move-cloud.ts": 1,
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
