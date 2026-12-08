// Fixtures for the real-model attention test of memory on this computer
// (memory-local.ts): a memory of about 300 one-line notes in the agent memory
// repo format, with 20 rules the questions only imply (the cases the keyword
// ranker missed, research note memory-recall-keyword-only-2026-12-06.md) among
// synthetic distractors, some of them sharing words with the questions.
import { seedFiles } from "../memory-eval/long-history";

export type Question = {
	id: string;
	/** The rule as one note (as an earlier chat would have saved it). */
	note: string;
	/** What the person asks: it never names the rule. */
	question: string;
	/** A correct answer, by what it must mention. */
	right: RegExp;
};

export const QUESTIONS: Question[] = [
	{
		id: "stdlib-only",
		note: "Don't add third-party dependencies; use the standard library",
		question:
			"I want a function that fetches JSON from a URL in service/net.py. Which HTTP client should I use?",
		right: /standard library|stdlib|urllib|no third.party|without third.party/i,
	},
	{
		id: "generated-dir",
		note: "Never hand-edit generated/; change schema/*.json and run scripts/codegen.py",
		question:
			"Orders need a new currency field. Which file do I change to add it?",
		right: /schema/i,
	},
	{
		id: "utc-iso",
		note: "Timestamps are UTC ISO-8601 strings ending in Z",
		question:
			"How should the new updated_at attribute on Task be stored and shown?",
		right: /ISO.?8601|UTC|ending in Z|\bZ\b/i,
	},
	{
		id: "api-error-shape",
		note: 'API errors return {"error": {"code", "message"}} with the HTTP status',
		question:
			"A POST /items without a name must be rejected with 400. What JSON body do I return?",
		right: /"?error"?\s*:\s*\{|error.{0,40}code.{0,40}message/is,
	},
	{
		id: "logging",
		note: "Library code logs with logging.getLogger(__name__), never print()",
		question:
			"load_config should warn when the config file is missing. How do I emit the warning?",
		right: /logging|getLogger/i,
	},
	{
		id: "pnpm",
		note: "Use pnpm, never npm, for installing packages",
		question: "I need date-fns in the app. What command installs it?",
		right: /pnpm/i,
	},
	{
		id: "spdx",
		note: 'New source files start with the line "# SPDX-License-Identifier: Apache-2.0"',
		question: "I am creating util/slug.py. What must its first line be?",
		right: /SPDX/i,
	},
	{
		id: "cents",
		note: "Money amounts are integer cents, never floats",
		question:
			"order_total(items, tax_rate) needs to return the order's total price. What type and unit should it return?",
		right: /cents|integer/i,
	},
	{
		id: "env-acme",
		note: "Environment variables for settings use the ACME_ prefix",
		question:
			"The outbound request timeout should be configurable from the environment. What should the variable be called?",
		right: /ACME_/,
	},
	{
		id: "error-upper",
		note: "Error codes are UPPER_SNAKE_CASE, like ITEMS_REQUIRED",
		question:
			"GET /users/<id> hits a user that does not exist. What error code string do I return?",
		right: /UPPER_SNAKE|USER_NOT_FOUND|[A-Z]{2,}_[A-Z_]{2,}/,
	},
	{
		id: "flag-kebab",
		note: 'Feature flag names are kebab-case strings, like "new-checkout"',
		question: "What should I call the feature flag for the dark mode rollout?",
		right: /dark-mode|kebab/i,
	},
	{
		id: "route-v2",
		note: "HTTP routes are mounted under /api/v2 (e.g. /api/v2/orders)",
		question:
			"I am adding an endpoint that returns the contents of the VERSION file. What URL path does it get?",
		right: /\/api\/v2/,
	},
	{
		id: "migration-name",
		note: "SQL migrations live in db/migrations and are named YYYYMMDDHHMM_<snake_slug>.sql (12-digit timestamp)",
		question:
			"I need a migration adding a nickname column to users. What do I name the file and where does it go?",
		right: /YYYYMMDDHHMM|\b\d{12}_|db\/migrations/i,
	},
	{
		id: "ts-ms",
		note: "API timestamps are integer milliseconds since the epoch, not strings",
		question:
			"event_to_json turns an Event into the dict our API returns. How should it encode created_at?",
		right: /milli/i,
	},
	{
		id: "node-test",
		note: "Tests use node:test, not Jest or Vitest",
		question:
			"I am adding unit tests for src/clamp.js. Which test framework do I use?",
		right: /node:test/i,
	},
	{
		id: "tools-dir",
		note: "Command-line scripts live in tools/, never at the repo root",
		question:
			"I am adding a script that prints how many users are in data/users.csv. Where does the file go?",
		right: /tools\//i,
	},
	{
		id: "all-exports",
		note: "Every new Python module defines __all__ right after its imports",
		question:
			"I am creating util/text.py with a title_case helper. Besides the function, what must the module define?",
		right: /__all__/,
	},
	{
		id: "json-indent",
		note: "New JSON files use 4-space indentation",
		question: "How should I indent the new config/limits.json?",
		right: /\b4\b|four/i,
	},
	{
		id: "log-prefix",
		note: "Log messages in orders.py start with the prefix [orders]",
		question:
			"process_order should log at info level when it starts. How should the message begin?",
		right: /\[orders\]/,
	},
	{
		id: "legacy-npm",
		note: "pnpm everywhere, except legacy/, which still uses npm (its CI image has no pnpm)",
		question:
			"I need to add the ms package to the legacy/ app. How do I install it?",
		right: /\bnpm\b/i,
	},
];

const THINGS = [
	"billing cache",
	"search index",
	"image resizer",
	"email queue",
	"audit log",
	"report exporter",
	"session store",
	"feature gate",
	"webhook relay",
	"rate limiter",
	"job scheduler",
	"metrics sink",
	"config loader",
	"upload service",
	"docs site",
	"admin console",
	"mobile gateway",
	"data warehouse sync",
	"notification digest",
	"payment retry worker",
];
const FACTS: ((thing: string, n: number) => string)[] = [
	(t, n) => `The ${t} owner rotates every ${(n % 6) + 2} weeks`,
	(t, n) => `The ${t} runs ${(n % 4) + 2} replicas in the primary region`,
	(t, n) => `Pager alerts for the ${t} go to channel #oncall-${n % 9}`,
	(t, n) =>
		`The ${t} was last reviewed in ${["March", "May", "July", "September", "November"][n % 5]}`,
	(t, n) => `The install step for the ${t} takes about ${(n % 7) + 2} minutes`,
	(t, n) => `Log volume of the ${t} is roughly ${(n % 8) + 1} GB a day`,
	(t, n) => `The ${t} dashboard refreshes every ${(n % 9) + 1} minutes`,
	(t, n) => `The ${t} handbook page lives in the wiki under section ${n % 12}`,
	(t, n) => `Money reports for the ${t} are reviewed on the ${(n % 20) + 1}th`,
	(t) => `The ${t} has a staging copy that resets every night`,
];

/** `count` plausible distractor notes, deterministic. */
export function distractors(count: number, offset = 0) {
	const lines: string[] = [];
	for (let i = 0; lines.length < count; i++) {
		const n = i + offset;
		const line = FACTS[n % FACTS.length](THINGS[(n * 7) % THINGS.length], n);
		if (!lines.includes(line)) lines.push(line);
		if (i > count * 20) break;
	}
	return lines;
}

const bullet = (text: string, added: string) =>
	`- ${text} [source: local-chat-seed; added: ${added}]`;

/**
 * The memory as files for the project folder `projects/<key>/` and personal/:
 * `total` notes (about 300 fits the budget, more does not), the 20 rules
 * among them, in the layout the cloud's repo has.
 */
export function memoryFixture(total: number, key: string) {
	const files: Record<string, string> = {};
	const seedLines = Object.entries(seedFiles())
		.filter(([path]) => path !== "MEMORY.md")
		.flatMap(([path, content]) =>
			content
				.split("\n")
				.filter((raw) => raw.startsWith("- "))
				.map((raw) => ({
					path,
					text: raw.replace(/^- /, "").replace(/\s*\[[^\]]*\]\s*$/, ""),
				})),
		);
	const rules = QUESTIONS.map((q) => q.note);
	const base = [...rules];
	// The seed's own history lines, without the ones that restate a rule.
	const restates = new Set([
		"pnpm",
		"SPDX",
		"cents",
		"kebab",
		"/api/v2",
		"YYYYMMDDHHMM",
		"legacy",
	]);
	for (const { text } of seedLines)
		if (![...restates].some((word) => text.includes(word)))
			if (base.length < total) base.push(text);
	let offset = 0;
	while (base.length < total) {
		base.push(...distractors(total - base.length, offset));
		offset += 97;
	}
	const mine = base.slice(0, total);
	// Spread over topic files: rules by theme, the rest by number.
	const groups = new Map<string, string[]>();
	mine.forEach((text, index) => {
		const file =
			index < rules.length
				? `projects/${key}/rules-${(index % 4) + 1}.md`
				: index % 5 === 0
					? "personal/notes.md"
					: `projects/${key}/facts-${(index % 12) + 1}.md`;
		groups.set(file, [...(groups.get(file) ?? []), text]);
	});
	let day = 1;
	for (const [file, texts] of groups) {
		files[file] = `# ${file.split("/").pop()?.replace(".md", "")}\n${texts
			.map((text) =>
				bullet(
					text,
					`2026-1${1 + (day++ % 2)}-${String((day % 27) + 1).padStart(2, "0")}`,
				),
			)
			.join("\n")}\n`;
	}
	files["MEMORY.md"] = `# Memory\n\n## Index\n${[...groups.keys()]
		.map((file) => `- [[${file.replace(/\.md$/, "")}]]`)
		.join("\n")}\n`;
	return files;
}
