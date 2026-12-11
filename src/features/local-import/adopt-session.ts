import type {
	AdoptImportAnswer,
	AgentSessionRow,
} from "#/domain/agent-sessions-view";

/**
 * Whether choosing this row asks for a second chat. Only a row the app marked
 * `newer` can: an app from before second chats marks none, so on it nothing
 * new is ever shown or sent.
 */
export function wantsNewChat(session: AgentSessionRow, asked: boolean) {
	return asked && session.newer === true;
}

/**
 * Makes the prepared session a chat. An ordinary choice calls the app exactly
 * as before (the id alone); the second argument goes only with "Import as new
 * chat". No new channel: the app's one `adopt` takes both.
 */
export function adoptSession(
	sessions:
		| {
				adopt(
					importId: string,
					options?: { readonly asNew?: boolean },
				): Promise<AdoptImportAnswer>;
		  }
		| undefined,
	importId: string,
	asNew: boolean,
): Promise<AdoptImportAnswer | undefined> {
	if (!sessions) return Promise.resolve(undefined);
	return asNew
		? sessions.adopt(importId, { asNew: true })
		: sessions.adopt(importId);
}
