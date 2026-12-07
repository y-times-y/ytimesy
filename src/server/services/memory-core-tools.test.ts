import { describe, expect, it } from "vitest";
import { createMemoryCore } from "#/domain/memory-core/core";
import type { MemoryStore } from "#/domain/memory-core/store";
import { withMemoryChanges } from "#/domain/memory-repo";
import { memoryCoreTools } from "./memory-core-tools";

function setup() {
	let files: Record<string, string> = {
		"MEMORY.md": "# Memory\n\n## Index\n- [[personal/style]]\n",
		"personal/style.md": "# style\n- Prefers tabs [added: 2026-10-01]\n",
	};
	const store: MemoryStore = {
		snapshot: async () => ({ head: "h", files: { ...files } }),
		commit: async (_base, changes) => {
			files = withMemoryChanges(files, changes);
			return { ok: true, hash: "h2" };
		},
	};
	const core = createMemoryCore({
		store,
		project: { fullName: "acme/web", name: "Web", repositoryIds: [7] },
		today: () => "2026-12-06",
		source: "local-chat-1",
	});
	const tools = memoryCoreTools(core) as Record<
		string,
		{ execute: (input: unknown, options: unknown) => Promise<string> }
	>;
	const run = (name: string, input: unknown) =>
		tools[name].execute(input, { toolCallId: "t", messages: [] });
	return { tools, run, files: () => files };
}

describe("memory tools of a chat on this computer", () => {
	it("offers the cloud's two read tools under their names, plus write, update and forget", () => {
		expect(Object.keys(setup().tools).sort()).toEqual([
			"forget_memory",
			"read_memory",
			"search_memory",
			"update_memory",
			"write_memory",
		]);
	});

	it("searches and reads the chat's scope", async () => {
		const { run } = setup();
		expect(await run("search_memory", { pattern: "tabs" })).toBe(
			"personal/style.md:2: - Prefers tabs [added: 2026-10-01]",
		);
		expect(await run("read_memory", { path: "personal/style.md" })).toContain(
			"2: - Prefers tabs",
		);
		expect(await run("read_memory", { path: "MEMORY.md" })).toContain(
			"Prefers tabs (added 2026-10-01)",
		);
	});

	it("writes, updates and forgets, and says what happened", async () => {
		const { run, files } = setup();
		expect(
			await run("write_memory", { text: "Uses pnpm", scope: "project" }),
		).toMatch(/^Remembered in projects\/acme-web--7\//);
		expect(
			Object.keys(files()).some((p) => p.startsWith("projects/acme-web--7/")),
		).toBe(true);
		expect(
			await run("update_memory", {
				path: "personal/style.md",
				line: 2,
				text: "Prefers tabs over spaces",
			}),
		).toBe("Updated.");
		expect(
			await run("forget_memory", { path: "personal/style.md", line: 2 }),
		).toMatch(/^Forgot: Prefers tabs over spaces/);
	});

	it("returns the refusal as the tool's text when a secret is saved", async () => {
		const { run, files } = setup();
		const before = JSON.stringify(files());
		expect(
			await run("write_memory", {
				text: "token ghp_abcdefghijklmnopqrstuvwxyz0123456789",
				scope: "personal",
			}),
		).toMatch(/^Not saved: .*secret/i);
		expect(JSON.stringify(files())).toBe(before);
	});
});
