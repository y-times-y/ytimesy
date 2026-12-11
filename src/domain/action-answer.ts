import { sessionViewAppliesToOpenChat } from "./sidebar-chats";

/**
 * What the page does with a server function's answer to an action on the open
 * chat (Stop, or a waiting message's Remove, Edit or Send). The answer is a
 * whole view, and the server answers an empty draft (no chat id) for a chat it
 * holds no record of: a chat only this computer holds. Applied over a chat
 * that is not running, that view emptied the pane (no transcript, the draft's
 * composer). So only the open chat's own view is applied; anything else leaves
 * the chat as shown and reads it again from where it lives. With no chat open
 * (a draft) the answer is applied as before.
 */
export function settleActionAnswer<
	View extends { readonly agentSessionId: string | null },
>(input: {
	readonly openChatId: string | undefined;
	readonly answer: View;
	readonly apply: (view: View) => void;
	readonly reread: () => void;
}) {
	if (
		!input.openChatId ||
		sessionViewAppliesToOpenChat({
			openChatId: input.openChatId,
			agentSessionId: input.answer.agentSessionId,
		})
	)
		input.apply(input.answer);
	else input.reread();
}
