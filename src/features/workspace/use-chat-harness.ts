import { useRef, useState } from "react";
import type { AgentProviderId } from "#/domain/agent-provider";
import { DEFAULT_COMPOSER_HARNESS_ID } from "#/domain/agent-provider";
import {
	type ChatHarnessFacts,
	openedChatHarness,
	type SidebarChat,
} from "#/domain/sidebar-chats";
import { chatChosenHarness } from "../sessions/chat-model-choices";

/** A view as far as the harness goes. */
type HarnessView = {
	readonly agentSessionId: string | null;
	readonly items: readonly { readonly kind: string }[];
};

/**
 * The open chat's harness, and the only place that sets it. A chat's harness
 * comes from the chat alone (openedChatHarness): one on a computer is on
 * ytimesy's own, whatever the server's record of it or the account's
 * connection is on; one that moved to the cloud follows the cloud's. Each way
 * it can change is a call here; none decides on its own.
 */
export function useChatHarness<View extends HarnessView>(input: {
	/** The chat open at the first paint, and its harness as far as it is known then. */
	readonly first: () => {
		readonly chatId: string | null;
		readonly harnessId: AgentProviderId | null;
	};
	/** What the page knows of a chat now: its row, its place, the view held. */
	readonly factsOf: (
		chatId: string,
		view?: View,
		listed?: readonly SidebarChat[],
	) => ChatHarnessFacts;
}) {
	const [first] = useState(input.first);
	const [harnessId, setHarnessId] = useState<AgentProviderId>(
		first.harnessId ?? DEFAULT_COMPOSER_HARNESS_ID,
	);
	/** The opened chat whose harness nothing says yet. */
	const unknownFor = useRef<string | null>(first.chatId);
	/** Each chat's own harness, and since when when it changed while the page was open. */
	const own = useRef(
		new Map<string, { readonly harness: AgentProviderId; since: number }>(),
	);
	// A landed view is applied from callbacks of an earlier render: always the latest facts.
	const factsOf = useRef(input.factsOf);
	factsOf.current = input.factsOf;

	/**
	 * The chat's harness; null while nothing says. A model picked in it and not
	 * sent yet counts until the chat itself changes harness (sent on, or changed
	 * on another device). Asking twice gives the same answer.
	 */
	function harnessOf(chatId: string, facts: ChatHarnessFacts) {
		const harness = openedChatHarness(facts);
		if (!harness) return null;
		const before = own.current.get(chatId);
		if (before?.harness !== harness)
			own.current.set(chatId, { harness, since: before ? Date.now() : 0 });
		return openedChatHarness({
			...facts,
			chosenHarnessId: chatChosenHarness(
				chatId,
				own.current.get(chatId)?.since,
			) as AgentProviderId | null,
		});
	}

	return {
		harnessId,
		/** The person's pick in the composer (or the composer's own, for a new chat). */
		picked: (id: AgentProviderId) => setHarnessId(id),
		/** Every way a chat opens: its own harness, never the one of the chat open before. */
		opened(chatId: string, view?: View, listed?: readonly SidebarChat[]) {
			const known = harnessOf(chatId, factsOf.current(chatId, view, listed));
			unknownFor.current = known ? null : chatId;
			setHarnessId(known ?? DEFAULT_COMPOSER_HARNESS_ID);
		},
		/** The server's view of the open chat (or, with no chat open, of the account) landed. */
		landed(view: View, connectionProvider: AgentProviderId | null) {
			const chatId = view.agentSessionId;
			if (!chatId) {
				if (connectionProvider) setHarnessId(connectionProvider);
				return;
			}
			const facts = factsOf.current(chatId, view);
			if (facts.onComputer) {
				// Not sent yet: the person may have picked a model of the cloud for it.
				if (hasMessage(view) || !chatChosenHarness(chatId)) setHarnessId("api");
				return;
			}
			// Not connected, or a view read for another harness: it says nothing.
			if (
				!connectionProvider ||
				(facts.listedHarnessId && facts.listedHarnessId !== connectionProvider)
			)
				return;
			const harness = harnessOf(chatId, facts);
			if (harness) setHarnessId(harness);
		},
		/**
		 * After every render: a chat opened before its row, its place or its view
		 * was read follows once one of them is (a model picked later stays), and a
		 * chat found to run on a computer goes on ytimesy's own harness.
		 */
		settle(view: View) {
			const chatId = view.agentSessionId;
			if (!chatId) return;
			const facts = factsOf.current(chatId, view);
			if (unknownFor.current === chatId) {
				const known = harnessOf(chatId, facts);
				if (!known) return;
				unknownFor.current = null;
				setHarnessId(known);
			} else if (facts.onComputer && harnessId !== "api" && hasMessage(view))
				setHarnessId("api");
		},
	};
}

const hasMessage = (view: HarnessView) =>
	view.items.some((item) => item.kind === "userMessage");
