import { CHANGE_MODEL_TOOL } from "./own-model";
import { AGENT_TOOL } from "./subagent";
import { THREAD_PEER_MESSAGE_TOOL } from "./thread-peer";

/**
 * The tools that may ask the person about a paid model instead of doing their
 * work (paid-model.ts). One list, because a tool that asks needs both halves:
 * its question drawn as a card, and its turn ended.
 */
export const PAID_MODEL_ASKING_TOOLS: readonly string[] = [
	AGENT_TOOL,
	CHANGE_MODEL_TOOL,
	THREAD_PEER_MESSAGE_TOOL,
];
