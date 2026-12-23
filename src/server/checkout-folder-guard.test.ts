import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Only services/chat-checkouts.ts decides where a chat's repository is on its
 * machine. A workspace host and a Freestyle machine keep it in different
 * places, and each file that worked the folder out itself got one of them
 * wrong (2026-12-23: commit, push, publishing, Files, the first install).
 * Need a chat's folder? chatCheckouts, or chatRepositoryWorkspace for one
 * repository and a way to run Git there.
 */
const RULES = [
	{
		what: "works out a checkout's folder",
		pattern: /\b(?:repositoryDirectory|projectCheckoutPath)\(/,
		allowed: {
			"server/services/chat-checkouts.ts": "decides it",
			"server/adapters/repository-setup.ts": "defines it",
			"domain/project-checkout.ts": "defines it",
			"domain/checkpoint-paths.ts":
				"a checkpoint names every folder with no machine to ask",
			"server/services/project-workspace.ts": "makes the checkout",
			"server/services/prepare-project-checkout.ts": "makes the checkout",
			"server/services/environment-build.ts": "makes the template's checkouts",
			"server/services/agent-session-machine.ts":
				"makes the checkout of a host chat restored onto Freestyle",
			"server/services/api-turn-workspace.ts":
				"a guess before the machine exists, corrected once it does",
			"server/adapters/freestyle/workspace-retention.ts":
				"Freestyle machines only",
		},
	},
	{
		what: "names a machine's home or checkout folder",
		pattern: /["'`]\/(?:home\/(?:ubuntu|agent)|workspace)(?:["'`]|\/\$\{)/,
		allowed: {
			"domain/checkpoint-paths.ts": "defines each provider's home",
			"domain/project-checkout.ts": "defines the host's checkout",
			"server/adapters/repository-setup.ts": "defines it",
			"server/services/environment-build.ts": "Freestyle templates only",
			"server/services/agent-session-machine.ts":
				"restores a host chat onto Freestyle",
			"server/services/api-turn-workspace.ts":
				"a guess before the machine exists, corrected once it does",
		},
	},
] as const;

const root = join(__dirname, "..");

function sources(dir: string): string[] {
	return readdirSync(dir).flatMap((entry) => {
		const path = join(dir, entry);
		if (statSync(path).isDirectory()) return sources(path);
		return /\.tsx?$/.test(entry) && !/\.(test|testing)\.tsx?$/.test(entry)
			? [path]
			: [];
	});
}

describe("where a chat's repository is", () => {
	const files = sources(root).map((file) => ({
		name: relative(root, file),
		text: readFileSync(file, "utf8"),
	}));

	it.each(RULES)("no other file $what", ({ pattern, allowed }) => {
		const found = files
			.filter(({ text }) => pattern.test(text))
			.map(({ name }) => name)
			.sort();
		// Equal, not a subset: an exception that is no longer needed goes too.
		expect(found).toEqual(Object.keys(allowed).sort());
	});
});
