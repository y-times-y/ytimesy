import type { ModelMessage } from "ai";
import { createMemoryCore } from "#/domain/memory-core/core";
import type { IndexArm } from "#/domain/memory-core/index-view";
import {
	isLocalMemoryPart,
	localMemoryInstructions,
	localMemoryPart,
} from "#/domain/memory-core/prompt";
import {
	currentRequestIndex,
	latestUserText,
} from "#/domain/memory-core/request";
import type { MemoryStore } from "#/domain/memory-core/store";
import type { MemoryProject } from "#/domain/memory-layout";
import {
	attachedMemory,
	memoryToday,
	withMemoryParts,
} from "#/domain/memory-repo";
import type { SessionItem } from "#/domain/session-item";
import { memoryCoreTools } from "./memory-core-tools";
import type { TurnMemory, TurnMemoryOwner } from "./turn-memory";

/**
 * Cross-chat memory for a chat that runs on this computer: the shared core
 * over files on this computer (local-memory-files.ts). Recall has no
 * embedding and no model or network call: the whole index of this chat's
 * scope rides on the chat's first request (up to a budget, then the keyword
 * ranker's best lines), and the agent searches the rest with its tools.
 * Nothing about memory leaves the computer: the recall marker the chat shows
 * carries counts, not note text, and there is no save hook, no VM clone and no
 * token. Memory never fails a turn.
 */
export async function localTurnMemory(
	owner: TurnMemoryOwner,
	options: {
		store: MemoryStore;
		project: MemoryProject | null;
		today?: () => string;
		/** Measurement only (the dev hook in device-memory.ts). */
		indexArm?: IndexArm;
	},
): Promise<TurnMemory> {
	const today = options.today ?? memoryToday;
	const core = createMemoryCore({
		...(options.indexArm ? { indexArm: options.indexArm } : {}),
		store: options.store,
		project: options.project,
		today,
		source: `local-chat-${owner.id.slice(0, 8)}`,
	});
	const memory: TurnMemory = {
		mode: "full",
		instructions: localMemoryInstructions({
			project: options.project?.fullName ?? null,
		}),
		tools: memoryCoreTools(core),
		async prepareVm() {},
		vmTokens: () => [],
		async releaseVm() {},
		async attach(messages, items) {
			const found = await memory.memoryParts(messages, items, async () => {
				throw new Error("no workspace");
			});
			if (!found) return { messages, recall: null };
			const next = [...messages];
			next[found.at] = withMemoryParts(
				messages[found.at] as { role: "user"; content: string },
				[...found.parts],
			) as ModelMessage;
			return { messages: next, recall: found.recall };
		},
		async memoryParts(messages, items) {
			const at = currentRequestIndex(messages, items);
			if (at < 0) return null;
			// A resumed step replays the part it already attached.
			if (attachedMemory(messages).some(isLocalMemoryPart)) return null;
			const first =
				items.filter((item: SessionItem) => item.kind === "userMessage")
					.length === 1;
			if (!first) return null;
			try {
				const view = await core.indexView(latestUserText(items));
				const part = localMemoryPart(view);
				if (!part) return null;
				return {
					at,
					parts: [part],
					recall: {
						head: null,
						index: true as const,
						indexLines: view.shown,
						lines: [],
					},
				};
			} catch (error) {
				console.warn("Local memory could not be read.", {
					error: error instanceof Error ? error.name : "unknown",
				});
				return null;
			}
		},
		async recordSaved(items) {
			return [...items];
		},
		async afterTurn() {},
	};
	return memory;
}
