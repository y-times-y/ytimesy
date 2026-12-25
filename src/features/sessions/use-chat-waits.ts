import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";
import type { BackgroundRun } from "#/domain/agent-panel";
import { desktopBridge } from "#/domain/desktop-bridge";
import type { SessionTurnStatus } from "#/domain/session-item";
import { hubTopic } from "#/domain/user-hub";
import { useHubRead } from "../workspace/user-hub-store";
import { stopBackgroundCommandFn } from "./background-commands.fn";
import { chatSideKeys } from "./chat-side-queries";
import { cancelChatWakeFn, readChatWakesFn } from "./chat-wakes.fn";
import type { ChatWait } from "./wake-lines";

/** The app's own store changes without the server's hub hearing of it; asking it costs no request. */
const ON_COMPUTER_REFRESH_MS = 5_000;

/**
 * What the open chat waits to be woken for, and the person's Cancel. The
 * wakes come from where the chat is kept (the server, or this computer's app),
 * the commands from its background commands.
 */
export function useChatWaits(input: {
	readonly sessionId: string | undefined;
	/** This computer's app holds the chat. */
	readonly heldHere: boolean;
	readonly turnStatus: SessionTurnStatus;
	readonly runs: readonly BackgroundRun[];
	/** Something woke the chat, or a wake changed. */
	readonly onChange: () => void;
}) {
	const { sessionId, heldHere, runs } = input;
	const app = heldHere ? desktopBridge()?.chats?.wakes : undefined;
	const wakes = useQuery({
		queryKey: chatSideKeys.wakes(sessionId, heldHere),
		queryFn: async () => {
			if (!sessionId) return [];
			if (heldHere) return app ? app({ chatId: sessionId }) : [];
			return readChatWakesFn({ data: { sessionId } });
		},
		enabled: Boolean(sessionId),
		refetchInterval: app ? ON_COMPUTER_REFRESH_MS : false,
	});
	const { refetch } = wakes;
	useHubRead(
		sessionId ? [hubTopic.wakes(sessionId)] : [],
		() => {
			void refetch({ cancelRefetch: false });
			input.onChange();
		},
		{ enabled: Boolean(sessionId) && !heldHere },
	);
	// A turn that just ended may have asked for one.
	// biome-ignore lint/correctness/useExhaustiveDependencies: read again when the turn's state changes.
	useEffect(() => {
		if (sessionId) void refetch({ cancelRefetch: false });
	}, [input.turnStatus]);

	const commands = runs.filter((run) => run.wake && run.status === "running");
	const waits: ChatWait[] = [
		...(wakes.data ?? []),
		...commands.map((run) => ({
			id: run.id,
			reason: run.command,
			problem: null,
		})),
	];
	const cancel = async (id: string) => {
		if (!sessionId) return;
		try {
			if (app) await app({ chatId: sessionId, cancel: id });
			else if (commands.some((run) => run.id === id))
				await stopBackgroundCommandFn({ data: { sessionId, commandId: id } });
			else await cancelChatWakeFn({ data: { sessionId, id } });
			await refetch();
		} catch {
			toast.error("Couldn't cancel it. Try again.");
		}
	};
	return { waits, cancel };
}
