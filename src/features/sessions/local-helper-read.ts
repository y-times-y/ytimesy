import type { AgentProviderId } from "#/domain/agent-provider";
import type { AgentTaskActivity } from "#/domain/child-task-activity";
import type {
	LocalChatList,
	LocalChatMiss,
	LocalChatPage,
} from "#/domain/local-chat-reads";
import { localHelperTasks } from "#/domain/local-helper-tasks";
import type { SessionItem, SessionTurnStatus } from "#/domain/session-item";

/** What the agent panel's read needs of the app's chat bridge. */
export type LocalHelperReadBridge = {
	list(): Promise<LocalChatList>;
	page(input: {
		readonly chatId: string;
		readonly turns?: number;
	}): Promise<LocalChatPage | LocalChatMiss>;
};

/** A helper is read as its last few turns, as the cloud reads one as its last page. */
const HELPER_TURNS = 3;

/**
 * The helpers of a chat that stays on this computer, from the app's own store
 * (no server read), as the agent panel's tasks. Null when the chat has none
 * there (or the app is off or older): the server's read then goes on.
 */
export async function readLocalHelperTasks(
	bridge: LocalHelperReadBridge,
	rootId: string,
	harnessId: AgentProviderId,
): Promise<AgentTaskActivity[] | null> {
	let listed: LocalChatList;
	try {
		listed = await bridge.list();
	} catch {
		return null;
	}
	if (!listed.available) return null;
	const helpers = (listed.helpers ?? []).filter(
		(helper) => helper.rootId === rootId,
	);
	if (!helpers.length) return null;
	const pages = new Map<
		string,
		{ items: readonly SessionItem[]; turnStatus: SessionTurnStatus }
	>();
	await Promise.all(
		helpers.map(async (helper) => {
			try {
				const read = await bridge.page({
					chatId: helper.id,
					turns: HELPER_TURNS,
				});
				if (read.local)
					pages.set(helper.id, {
						items: read.items,
						turnStatus: read.turnStatus,
					});
			} catch {
				// A helper whose transcript cannot be read shows without one.
			}
		}),
	);
	return localHelperTasks({ rootId, helpers, pages, harnessId });
}
