import { runningBackgroundCommands } from "#/domain/background-command";
import type { WakeLineView } from "#/domain/chat-wake";
import { type HelperWake, helperWaitsFor } from "#/domain/helper-wait";
import type { SessionItem } from "#/domain/session-item";
import { backgroundCommandMaxSeconds } from "../services/api-command-scope";
import type { HelperWaits, LocalHelperStorage } from "./local-helpers";

/**
 * What helpers on this computer wait to be woken by (src/domain/helper-wait.ts):
 * their wakes in the app's store, and commands their own transcripts record.
 */

const DAY = 24 * 60 * 60_000;

export type LocalHelperWaitsDeps = {
	readonly storage: LocalHelperStorage;
	/** A chat's transcript in the app's store. */
	readonly items: (chatId: string) => readonly unknown[];
	readonly wakes: {
		readonly ofHelper: (helperId: string) => readonly HelperWake[];
		readonly endOf: (helperIds: readonly string[]) => void;
	};
	/** A wake's message waits in the helper's inbox for its next turn. */
	readonly unread: (helperId: string) => boolean;
	/** Stops a command a helper left running; its card closes by itself. */
	readonly stopCommand: (helperId: string, commandId: string) => void;
	readonly now?: () => number;
};

const itemsOf = (deps: LocalHelperWaitsDeps, chatId: string) =>
	deps.items(chatId) as readonly SessionItem[];

export function createLocalHelperWaits(deps: LocalHelperWaitsDeps) {
	const now = deps.now ?? Date.now;
	const runningIn = (chatId: string) =>
		runningBackgroundCommands(
			itemsOf(deps, chatId),
			now(),
			backgroundCommandMaxSeconds(),
		);

	/** What the helper still waits for as its turn ends with these items; none: it reports. */
	function waitsFor(helperId: string, items: readonly SessionItem[]) {
		const arrived: HelperWake[] = deps.unread(helperId)
			? [
					{
						id: "arrived",
						reason: "what just came in",
						repeats: false,
						active: false,
						fires: 1,
						unread: true,
					},
				]
			: [];
		return helperWaitsFor({
			wakes: [...deps.wakes.ofHelper(helperId), ...arrived],
			items,
			toldToStop: deps.storage.get(helperId)?.budget?.stopAtStep !== undefined,
			now: now(),
			commandMaxSeconds: backgroundCommandMaxSeconds(),
		});
	}

	return {
		waitsFor,
		pending: (helperId) =>
			deps.wakes.ofHelper(helperId).length > 0 ||
			runningIn(helperId).some((command) => command.wake),
		end(helperIds) {
			deps.wakes.endOf(helperIds);
			for (const helperId of helperIds)
				for (const command of runningIn(helperId))
					if (command.wake) deps.stopCommand(helperId, command.id);
		},
		/** The commands a helper left running, for the watcher that wakes it. */
		openCommands: (helperId: string) =>
			runningIn(helperId).map((command) => command.id),
		/** The helpers' command waits as the chat's page shows them. */
		shownBelow: (rootId: string): WakeLineView[] =>
			deps.storage
				.family(rootId)
				.filter((helper) => helper.taskState !== "idle")
				.flatMap((helper) =>
					runningIn(helper.id)
						.filter((command) => command.wake)
						.map((command) => ({
							id: command.id,
							reason: command.label,
							problem: null,
							helperId: helper.id,
						})),
				),
		/** The commands a chat and its helpers asked to be woken by (commandWakeRefusal). */
		commandWakes(rootId: string) {
			const chats = [
				rootId,
				...deps.storage.family(rootId).map((helper) => helper.id),
			];
			const started = chats.flatMap((chatId) =>
				itemsOf(deps, chatId).flatMap((item) =>
					item.kind === "dynamicToolCall" && item.background?.wake
						? [item.background.startedAt]
						: [],
				),
			);
			return {
				running: chats.flatMap(runningIn).filter((command) => command.wake)
					.length,
				today: started.filter((at) => at > now() - DAY).length,
			};
		},
	} satisfies HelperWaits & Record<string, unknown>;
}
