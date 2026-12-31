import { randomUUID } from "node:crypto";
import {
	type BackgroundCommandExit,
	backgroundCommandNoticeMessage,
} from "#/domain/background-command";
import type { LocalSendRequest } from "./local-send";

/**
 * Background commands of chats on this computer (docs/local-helpers.md has the
 * same shape for helpers' reports): a command the agent left running keeps
 * going after its turn ends. In the cloud a watcher sees the exit and wakes
 * the chat with the command's notice (background-command-notices.ts); the
 * server holds no record of a chat on this computer, so this computer does it:
 * while the chat is idle, the commands its timeline records as running are
 * observed here, and an exit nobody learnt of is claimed and sent into the
 * chat through the app's own queue, like a helper's report. Each exit seen is
 * recorded on the command's card here (a turn on this computer holds only its
 * own items, so the wake turn cannot), so the chat no longer shows it running.
 */
export type LocalBackgroundWakeDeps = {
	/** The commands the chat's timeline records as running, its folder and its model route; null when none. */
	readonly open: (chatId: string) => {
		readonly ids: readonly string[];
		readonly folder: string;
		readonly modelId: string;
	} | null;
	/** Whether no turn runs in the chat (a running turn observes its own commands). */
	readonly idle: (chatId: string) => boolean;
	/** Whether the person stopped the chat's last turn: a notice waits for their next message. */
	readonly stopped?: (chatId: string) => boolean;
	/** One observation on this computer, claiming the notice of an exit nobody learnt of (`fresh`). */
	readonly observe: (input: {
		readonly chatId: string;
		readonly folder: string;
		readonly ids: readonly string[];
	}) => Promise<
		readonly (BackgroundCommandExit & { readonly fresh: boolean })[]
	>;
	/** Records the exits on the chat's command cards, so the chat no longer shows them running. */
	readonly close?: (
		chatId: string,
		exits: readonly BackgroundCommandExit[],
	) => void;
	/** The notice into the chat (the app's queue): taken when it started or waits. */
	readonly wake: (request: LocalSendRequest) => Promise<unknown>;
	readonly intervalMs?: number;
};

export function createLocalBackgroundWake(deps: LocalBackgroundWakeDeps) {
	/** Chats whose turn ended with commands maybe still running. */
	const watched = new Set<string>();
	/** A claimed notice not taken yet (the send was declined): sent again, never lost. */
	const pending = new Map<string, LocalSendRequest>();
	let ticking: Promise<void> | null = null;
	let timer: ReturnType<typeof setInterval> | null = null;

	const taken = (outcome: unknown) => {
		const result = outcome as { started?: boolean; queued?: boolean } | null;
		return result?.started === true || result?.queued === true;
	};

	async function tickChat(chatId: string) {
		if (!deps.idle(chatId)) return;
		const waiting = pending.get(chatId);
		if (waiting) {
			if (deps.stopped?.(chatId)) return;
			if (taken(await deps.wake(waiting).catch(() => null)))
				pending.delete(chatId);
			return;
		}
		const open = deps.open(chatId);
		if (!open?.ids.length) {
			watched.delete(chatId);
			return;
		}
		const exits = await deps
			.observe({ chatId, folder: open.folder, ids: open.ids })
			.catch(() => []);
		// Every exit seen closes its card (the wake turn holds only its own items).
		if (exits.length) deps.close?.(chatId, exits);
		const fresh = exits.filter((exit) => exit.fresh);
		if (!fresh.length) return;
		const request: LocalSendRequest = {
			chatId,
			text: backgroundCommandNoticeMessage(fresh),
			sentBy: "wake",
			modelId: open.modelId,
			clientTurnId: randomUUID(),
		};
		if (
			deps.stopped?.(chatId) ||
			!taken(await deps.wake(request).catch(() => null))
		)
			pending.set(chatId, request);
	}

	async function tick() {
		ticking ??= (async () => {
			for (const chatId of [...watched]) await tickChat(chatId);
		})().finally(() => {
			ticking = null;
		});
		return ticking;
	}

	return {
		/** A turn of the chat ended: its commands are watched until none runs. */
		watch(chatId: string) {
			watched.add(chatId);
			timer ??= setInterval(() => void tick(), deps.intervalMs ?? 2_000);
			timer.unref?.();
		},
		tick,
		watching: () => [...watched],
		stop() {
			if (timer) clearInterval(timer);
			timer = null;
		},
	};
}
