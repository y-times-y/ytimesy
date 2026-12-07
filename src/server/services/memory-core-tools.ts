import { type ToolSet, tool } from "ai";
import { z } from "zod";
import type { MemoryCore } from "#/domain/memory-core/core";
import { MEMORY_AGENT_ENTRY_MAX } from "#/domain/memory-core/safety";
import { memoryReadTools } from "./memory-read-tools";

/**
 * The memory tools of a chat on this computer, over the shared core: the
 * read tools keep the names and meaning the cloud's helpers already have
 * (`search_memory`, `read_memory`, memory-read-tools.ts); `write_memory`,
 * `update_memory` and `forget_memory` are the writes. A refusal (a secret, a
 * too long entry, a full memory) comes back as the tool's text, never an
 * error that ends the turn.
 */
export function memoryCoreTools(core: MemoryCore): ToolSet {
	const read = memoryReadTools(() => core.files(), {
		search: "search_memory",
		read: "read_memory",
	}) as Record<
		string,
		{ execute: (input: never, options: never) => Promise<string> }
	>;
	const reply = (
		result: { ok: true; message: string } | { ok: false; error: string },
	) => (result.ok ? result.message : `Not saved: ${result.error}`);
	const where = z
		.object({
			path: z
				.string()
				.describe("The note file from a search result, e.g. personal/style.md"),
			line: z
				.number()
				.int()
				.min(1)
				.describe("The line number from the search result"),
		})
		.strict();
	return {
		search_memory: read.search_memory as never,
		read_memory: tool({
			description:
				"Read lines of a memory note file (1-based, at most 200 lines per call). `MEMORY.md` gives the index of every note shown to you at chat start.",
			inputSchema: z.object({
				path: z.string(),
				from: z.number().int().min(1).optional(),
				to: z.number().int().min(1).optional(),
			}),
			execute: async (input, options) => {
				if (input.path === "MEMORY.md" || input.path === "index")
					return (await core.indexView(null)).text || "memory is empty";
				return (
					read.read_memory.execute as (
						i: unknown,
						o: unknown,
					) => Promise<string>
				)(input, options);
			},
		}),
		write_memory: tool({
			description: `Save one note to memory: one short fact, preference, decision or correction (at most ${MEMORY_AGENT_ENTRY_MAX} characters). scope "project" is about this project's code, data, domain or decisions; "personal" is about the user for every project. Secrets (keys, tokens, passwords, .env values) are refused.`,
			inputSchema: z.object({
				text: z.string().min(1),
				scope: z.enum(["project", "personal"]),
				always: z
					.boolean()
					.optional()
					.describe("A rule every change must follow whatever the task"),
				topic: z
					.string()
					.max(80)
					.optional()
					.describe(
						"A topic file name such as tooling; chosen for you if omitted",
					),
			}),
			execute: async (input) => reply(await core.remember(input)),
		}),
		update_memory: tool({
			description:
				"Change one existing note in place (its text, its scope or whether it is an always-on rule), given the path and line number from a search result.",
			inputSchema: where.extend({
				text: z.string().min(1).optional(),
				scope: z.enum(["project", "personal"]).optional(),
				always: z.boolean().optional(),
			}),
			execute: async (input) => reply(await core.update(input)),
		}),
		forget_memory: tool({
			description:
				"Delete one note that is wrong or no longer true, given the path and line number from a search result.",
			inputSchema: where,
			execute: async (input) => reply(await core.forget(input)),
		}),
	};
}
