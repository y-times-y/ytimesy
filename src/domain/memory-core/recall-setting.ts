/**
 * How the cloud's read hook recalls, per user (`memoryRecall`):
 * - `embeddings`: the hybrid of embedding similarity and keywords (today's
 *   behaviour and the default);
 * - `keyword`: keywords only, no embedding model call at all;
 * - `index`: the whole text index of the chat's scope in the first request
 *   (the same view a computer's chats get), no read hook.
 * With `embeddings`, an embedder that fails or times out falls back to the
 * keyword ranking instead of recalling nothing.
 *
 * Stored per user without a schema change: a deployment list of
 * `<user id>=<mode>` pairs (YTIMESY_MEMORY_RECALL_USERS) and a deployment
 * default (YTIMESY_MEMORY_RECALL). A user column can replace the list later.
 */
export const MEMORY_RECALL_MODES = ["embeddings", "keyword", "index"] as const;
export type MemoryRecallMode = (typeof MEMORY_RECALL_MODES)[number];
export const DEFAULT_MEMORY_RECALL: MemoryRecallMode = "embeddings";

export function parseMemoryRecall(value: unknown): MemoryRecallMode | null {
	return MEMORY_RECALL_MODES.includes(value as MemoryRecallMode)
		? (value as MemoryRecallMode)
		: null;
}

export function memoryRecallFor(
	userId: string,
	env: {
		readonly YTIMESY_MEMORY_RECALL?: string;
		readonly YTIMESY_MEMORY_RECALL_USERS?: string;
	} = process.env,
): MemoryRecallMode {
	for (const pair of (env.YTIMESY_MEMORY_RECALL_USERS ?? "").split(",")) {
		const [id, mode] = pair.split("=").map((part) => part.trim());
		if (id === userId) {
			const parsed = parseMemoryRecall(mode);
			if (parsed) return parsed;
		}
	}
	return parseMemoryRecall(env.YTIMESY_MEMORY_RECALL) ?? DEFAULT_MEMORY_RECALL;
}
