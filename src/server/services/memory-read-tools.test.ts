import { describe, expect, it } from "vitest";
import { memoryReadTools } from "./memory-read-tools";

const files = {
	"personal/style.md": "# style\n- Prefers tabs\n- Short replies\n",
	"projects/a--1/tooling.md": "# tooling\n- Installs with pnpm\n",
};
type Exec = { execute: (input: unknown, options: unknown) => Promise<string> };
const run = (tools: Record<string, unknown>, name: string, input: unknown) =>
	(tools[name] as Exec).execute(input, { toolCallId: "t", messages: [] });

describe("memory read tools (characterization)", () => {
	const tools = memoryReadTools(() => files, {
		search: "search_memory",
		read: "read_memory",
	});

	it("searches every line by case-insensitive regex, as path:line: text", async () => {
		expect(await run(tools, "search_memory", { pattern: "PNPM" })).toBe(
			"projects/a--1/tooling.md:2: - Installs with pnpm",
		);
		expect(await run(tools, "search_memory", { pattern: "zzz" })).toBe(
			"no matches",
		);
	});

	it("takes an invalid regex as plain text", async () => {
		expect(await run(tools, "search_memory", { pattern: "(tabs" })).toBe(
			"no matches",
		);
	});

	it("reads a file by lines, numbered, and says when it is missing", async () => {
		expect(
			await run(tools, "read_memory", { path: "personal/style.md", from: 2 }),
		).toBe(
			"personal/style.md (4 lines)\n2: - Prefers tabs\n3: - Short replies\n4: ",
		);
		expect(await run(tools, "read_memory", { path: "nope.md" })).toBe(
			"no such file: nope.md",
		);
		expect(await run(tools, "read_memory", { path: "../etc/passwd" })).toBe(
			"no such file: ../etc/passwd",
		);
	});
});
