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
 * the effective chat (sessionItemsSql) and clears the tail in the same
 * statement (foldTailSetSql, or the finalize / legacy-rewrite branches), so
 * none can leave a tail over a newer array; the progress and checkpoint
 * writes of a chat with its tail switch on do not appear here at run time.
 */
const REWRITES_ALLOWED: Record<string, number> = {
	// enqueue, finalize, legacy progress and checkpoint, replaced card, the notice and stale-turn sweeps
	"src/server/adapters/api-turns.ts": 5,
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
	"src/server/adapters/conversation-recovery.ts": 1,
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

it("every statement that rewrites the whole column also clears or folds the tail", () => {
	const missing: string[] = [];
	for (const file of files("src/server")) {
		const source = readFileSync(file, "utf8");
		for (const match of source.matchAll(WHOLE_REWRITE)) {
			const around = source.slice(
				match.index ?? 0,
				(match.index ?? 0) + match[0].length + 260,
			);
			if (!/foldTailSetSql|items_tail|CLEAR_TAIL/.test(around))
				missing.push(`${file}: ${match[0].slice(0, 80).replace(/\s+/g, " ")}`);
		}
	}
	expect(missing).toEqual([]);
});
