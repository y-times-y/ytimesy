import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";
import type { BackgroundRun } from "#/domain/agent-panel";
import type { AgentTask } from "#/domain/agent-task";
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
 * The running commands the chat or one of its helpers asked to be woken by.
 * A stopped or finished helper waits for nothing: its command is being ended.
 */
export function waitedCommands(
	sessionId: string | undefined,
	runs: readonly BackgroundRun[],
	helpers: readonly Pick<AgentTask, "id" | "status">[],
) {
	const waiting = new Set(
		helpers
			.filter((helper) => ["working", "waiting"].includes(helper.status))
			.map((helper) => helper.id),
	);
	return runs.filter(
		(run) =>
			run.wake &&
			run.status === "running" &&
			(run.chatId === sessionId || waiting.has(run.chatId)),
	);
}

/**
 * What the open chat and its helpers wait to be woken for, and the person's Cancel. The
 * wakes come from where the chat is kept (the server, or this computer's app),
 * the commands from its background commands.
 */
export function useChatWaits(input: {
	readonly sessionId: string | undefined;
	/** This computer's app holds the chat. */
	readonly heldHere: boolean;
	readonly turnStatus: SessionTurnStatus;
	readonly runs: readonly BackgroundRun[];
	readonly helpers: readonly Pick<AgentTask, "id" | "status">[];
	/** Something woke the chat, or a wake changed. */
	readonly onChange: () => void;
	/** The person ended one: the chat is read again, its command's card has closed. */
	readonly onCancelled: () => void;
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

	const commands = waitedCommands(sessionId, runs, input.helpers);
	const kept = wakes.data ?? [];
	const waits: ChatWait[] = [
		...kept,
		...commands
			.filter((run) => !kept.some((wait) => wait.id === run.id))
			.map((run) => ({
				id: run.id,
				reason: run.command,
				problem: null,
				...(run.chatId === sessionId ? {} : { helperId: run.chatId }),
			})),
	];
	const cancel = async (id: string) => {
		if (!sessionId) return;
		const command = commands.find((run) => run.id === id);
		try {
			if (app) await app({ chatId: sessionId, cancel: id });
			else if (command)
				await stopBackgroundCommandFn({
					data: { sessionId: command.chatId, commandId: id },
				});
			else await cancelChatWakeFn({ data: { sessionId, id } });
			// An idle chat is not read by itself: without this its line stayed.
			input.onCancelled();
			await refetch();
		} catch {
			toast.error("Couldn't cancel it. Try again.");
		}
	};
	return { waits, cancel };
}
