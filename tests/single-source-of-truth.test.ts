import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * One answer per question (the class of the owner's bug of 2026-12-14: the
 * composer said the computer runs Claude Code while the local Super agent's
 * tools said "No model is connected", because the local port answered the
 * model list itself). Each question below has ONE function; only the modules
 * listed may compute the answer themselves (the function's home, and the
 * stores and queries that hold the facts it reads). Anything else must call
 * the function. A new caller of the primitives is a new answer: route it
 * through the function, or add it here with the reason in review.
 */
const ROOT = join(import.meta.dirname, "..");
const SOURCES = ["src", "packages/desktop/src"];

type Rule = {
	readonly question: string;
	/** The one function every surface calls. */
	readonly answer: string;
	/** What computing the answer by hand looks like. */
	readonly pattern: RegExp;
	/** The modules allowed to match `pattern` (repository paths). */
	readonly allowed: readonly string[];
};

const RULES: readonly Rule[] = [
	{
		question: "which models can this computer run (the list)",
		answer: "capabilityModels (src/domain/local-capabilities.ts)",
		pattern: /\blocalModelOptions\(/,
		allowed: ["src/domain/local-route.ts", "src/domain/local-capabilities.ts"],
	},
	{
		question:
			"which models can this computer run (for the composer, the web view of the computer, start and the Super agent)",
		answer:
			"capabilityModels, wrapped by computerThreadChoices (src/domain/y-squared-local.ts) where usability and reasons are needed",
		pattern: /\bcapabilityModels\(/,
		allowed: [
			"src/domain/local-capabilities.ts",
			"src/domain/y-squared-local.ts",
			"src/domain/subagent-model-choice.ts",
		],
	},
	{
		question:
			"what a Super agent may choose a thread's model from (the model choices with failover and reasons)",
		answer:
			"ySquaredThreadModels (src/server/services/y-squared-models.ts) or computerThreadChoices (src/domain/y-squared-local.ts)",
		pattern: /\bfailover:\s*(?:true|false)\s*,/,
		allowed: ["src/domain/y-squared-local.ts"],
	},
	{
		question: "where does this chat run (this computer's view)",
		answer: "chatRunsHere (src/domain/chat-place-toggle.ts)",
		pattern: /\bchatRunsHere\(/,
		allowed: [
			"src/domain/chat-place-toggle.ts",
			"src/features/local-devices/local-chat-place.tsx",
		],
	},
	{
		question: "is this chat held and run on this computer only (local-only)",
		answer: "heldRunsHere (src/domain/chat-place-toggle.ts)",
		pattern: /\bheldRunsHere\(/,
		allowed: [
			"src/domain/chat-place-toggle.ts",
			"src/domain/local-thread-list.ts",
			"src/features/sessions/local-session-source.ts",
		],
	},
	{
		question:
			"is this chat local-only or moved to the cloud (the flags heldRunsHere reads)",
		answer: "heldRunsHere / chatRunsHere (src/domain/chat-place-toggle.ts)",
		pattern: /\.movedToCloud\b|\blocalOnly\s*===\s*true/,
		allowed: [
			"src/domain/chat-place-toggle.ts",
			"src/domain/local-thread-list.ts",
			"src/domain/local-projects.ts",
			"src/domain/local-first-active.ts",
			"src/features/app/renderer-diagnostics.ts",
			"src/features/workspace/workspace-home.tsx",
			"src/features/workspace/project-sidebar.tsx",
			"src/features/sessions/local-session-source.ts",
			"src/features/local-devices/use-live-computer-folders.ts",
			"packages/desktop/src/local/store-chats/store.ts",
			"packages/desktop/src/local/store-chats/chat-reads.ts",
			"packages/desktop/src/local/store-chats/rollout.ts",
		],
	},
	{
		question: "where does this chat run (the server's record)",
		answer: "chatPlacement (src/server/adapters/local-devices.ts)",
		pattern: /\bexecution_place\b/,
		allowed: [
			"src/server/adapters/local-devices.ts",
			"src/server/adapters/training-consent.ts",
			"src/server/adapters/agent-sessions.ts",
			"src/server/adapters/device-move-cloud.ts",
			"src/server/adapters/content-free-turns.ts",
			"src/server/adapters/device-move.ts",
			"src/server/adapters/projects.ts",
			"src/server/adapters/local-chat-visibility.ts",
			"src/server/adapters/conversation-fork.ts",
			"src/server/adapters/crew-facts.ts",
			"src/server/adapters/super-agents.ts",
			"src/server/adapters/y-mode.ts",
			"src/server/adapters/api-turns.ts",
			"src/server/edge/executor.ts",
			"src/server/edge/y-squared-crew-service.ts",
			"src/server/services/conversation-recovery.ts",
		],
	},
];

function files(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (name === "node_modules" || name.startsWith(".")) return [];
		if (statSync(path).isDirectory()) return files(path);
		return /\.(ts|tsx)$/.test(name) &&
			!/\.test\.tsx?$/.test(name) &&
			!/(^|\/)test-[^/]*\.ts$/.test(path)
			? [path]
			: [];
	});
}

/** Code without comments, so a comment naming a primitive is not a use. */
function code(source: string) {
	return source
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.split("\n")
		.filter((line) => !/^\s*\/\//.test(line))
		.join("\n");
}

const sources = SOURCES.flatMap((base) => files(join(ROOT, base))).map(
	(file) => ({
		path: relative(ROOT, file),
		code: code(readFileSync(file, "utf8")),
	}),
);

describe("one answer per question: only the listed modules compute it", () => {
	for (const rule of RULES)
		it(`${rule.question}: ${rule.answer}`, () => {
			const outside = sources
				.filter((file) => rule.pattern.test(file.code))
				.map((file) => file.path)
				.filter((path) => !rule.allowed.includes(path));
			expect(
				outside,
				`These modules compute "${rule.question}" themselves; call ${rule.answer} instead`,
			).toEqual([]);
		});

	it("every allowed module still exists and still matches (the lists do not rot)", () => {
		for (const rule of RULES)
			for (const path of rule.allowed) {
				const file = sources.find((entry) => entry.path === path);
				expect(file, `${path} (${rule.question})`).toBeDefined();
				expect(
					rule.pattern.test(file?.code ?? ""),
					`${path} no longer computes "${rule.question}": take it off the list`,
				).toBe(true);
			}
	});
});
