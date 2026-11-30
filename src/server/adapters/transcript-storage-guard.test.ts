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

/** Sites that still rewrite the whole column, with why each is still allowed. */
const REWRITES_ALLOWED: Record<string, number> = {
	// progress, checkpoint, finalize, send, replaced-card and notice writes: stage 2 moves them to rows / the tail
	"src/server/adapters/api-turns.ts": 7,
	"src/server/adapters/agent-sessions.ts": 2,
	// idle-chat writers (no running turn): stage 3
	"src/server/adapters/background-command-sessions.ts": 1,
	"src/server/adapters/conversation-recovery.ts": 1,
	"src/server/adapters/memory-settings.ts": 1,
	"src/server/adapters/subagents.ts": 1,
	"src/server/adapters/thread-model.ts": 1,
};

/** Whole-column reads that still exist; all but the explicit ones go through session-items-sql.ts. */
const READS_ALLOWED: Record<string, number> = {
	"src/server/adapters/agent-sessions.ts": 2,
	"src/server/adapters/api-turns.ts": 1,
	"src/server/adapters/attempt-loop-store.ts": 1,
	"src/server/adapters/conversation-recovery.ts": 1,
	"src/server/adapters/interruption-events.ts": 1,
	"src/server/adapters/memory-settings.ts": 3,
	"src/server/adapters/subagents.ts": 1,
	"src/server/services/subagent-turn-recovery.ts": 1,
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
