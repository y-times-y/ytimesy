import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Merging a migration changes the production database at once, minutes before
 * the code that goes with it is live, and a rolled back deploy runs older code
 * on the new schema. So a migration must keep the code already running working:
 * add first, remove in a later one. When a line here is safe after all, say why
 * on the line above it: `-- old code is fine: <reason>`.
 */
const FOLDER = "supabase/migrations";
/** Older ones have run. */
const SINCE = "20261226120000";

const BREAKS: readonly [RegExp, string][] = [
	[
		/\bdrop\s+(table|view|function|type)\b/i,
		"removes something running code may use",
	],
	[/\bdrop\s+column\b/i, "removes a column running code may read"],
	[
		/\brename\s+(to|column|constraint)\b/i,
		"renames something running code uses",
	],
	[
		/\balter\s+(column\s+)?\w+\s+(set\s+data\s+)?type\b/i,
		"changes a column's type and locks its table",
	],
	[/\bset\s+not\s+null\b/i, "refuses rows running code still writes"],
	[
		/\badd\s+(column\s+)?(if\s+not\s+exists\s+)?(?!constraint\b)[^,;]*\bnot\s+null\b(?![^,;]*\b(default|generated)\b)(?<!\bdefault\b[^,;]*)/i,
		"adds a required column running code does not fill",
	],
];

function unsafeStatements(sql: string): string[] {
	const problems: string[] = [];
	const lines = sql.split("\n");
	let statement = "";
	let excused = false;
	for (const line of lines) {
		if (/^\s*--\s*old code is fine:\s*\S/i.test(line)) excused = true;
		statement += `${line.replace(/--.*$/, "")}\n`;
		if (!statement.includes(";")) continue;
		if (!excused)
			for (const [pattern, why] of BREAKS)
				if (pattern.test(statement))
					problems.push(
						`${statement.trim().replace(/\s+/g, " ").slice(0, 120)}: ${why}`,
					);
		statement = "";
		excused = false;
	}
	return problems;
}

describe("migrations keep the running code working", () => {
	it("no new migration removes, renames or requires what the live code does not know", () => {
		const problems = readdirSync(FOLDER)
			.filter((file) => file.endsWith(".sql") && file.slice(0, 14) > SINCE)
			.flatMap((file) =>
				unsafeStatements(readFileSync(`${FOLDER}/${file}`, "utf8")).map(
					(problem) => `${file}: ${problem}`,
				),
			);
		expect(problems).toEqual([]);
	});

	it("knows safe statements from ones that break the live code", () => {
		for (const safe of [
			"create table if not exists a (id int not null);",
			"alter table a add column if not exists b text;",
			"alter table a add column b int not null default 0;",
			"alter table a add column b int default 0 not null;",
			"alter table a add constraint c check (b is not null) not valid;",
			"drop index concurrently if exists a_b;",
			"-- old code is fine: nothing has read it since November\nalter table a drop column b;",
		])
			expect(unsafeStatements(safe), safe).toEqual([]);
		for (const unsafe of [
			"alter table a drop column b;",
			"drop table a;",
			"alter table a rename column b to c;",
			"alter table a add column b int not null;",
			"alter table a alter column b set not null;",
			"alter table a alter column b type bigint;",
		])
			expect(unsafeStatements(unsafe), unsafe).toHaveLength(1);
	});
});
