import { useSyncExternalStore } from "react";
import type { ChatView } from "./mod-runtime";

/**
 * What the open page offers mods, registered by the parts that own it: the
 * open chat (workspace) and the message box (composer). A mod reaches these
 * only through the runtime, after its manifest allows the call.
 */
type Composer = {
	insert(text: string): void;
	send(text: string): void;
};

type Threads = {
	list(): unknown;
	/** The Super agents section's rows. */
	superAgents(): unknown;
	open(id: string): boolean;
};
type Files = { open(path: string): boolean };

let chat: (() => ChatView | null) | null = null;
let composer: Composer | null = null;
let threads: Threads | null = null;
let files: Files | null = null;

export const modPage = {
	setChat(reader: (() => ChatView | null) | null) {
		chat = reader;
	},
	readChat: () => chat?.() ?? null,
	/** The message box on screen; returns its removal (only its own). */
	setComposer(next: Composer) {
		composer = next;
		return () => {
			if (composer === next) composer = null;
		};
	},
	composer: () => composer,
	/** The sidebar's threads (parts with threads.read); returns its removal. */
	setThreads(next: Threads) {
		threads = next;
		return () => {
			if (threads === next) threads = null;
		};
	},
	threads: () => threads,
	/** The open chat's files panel (parts with files.read); returns its removal. */
	setFiles(next: Files) {
		files = next;
		return () => {
			if (files === next) files = null;
		};
	},
	files: () => files,
};

/** Status items' text by slot key (`<mod>:<slot>`), set by mods with status.set. */
const statusText = new Map<string, string>();
const statusListeners = new Set<() => void>();
let statusVersion = 0;
export const modStatus = {
	set(key: string, text: string) {
		if (statusText.get(key) === text) return;
		if (text) statusText.set(key, text);
		else statusText.delete(key);
		statusVersion++;
		for (const listener of statusListeners) listener();
	},
	get: (key: string) => statusText.get(key) ?? "",
};
export function useModStatus(key: string) {
	useSyncExternalStore(
		(listener) => {
			statusListeners.add(listener);
			return () => statusListeners.delete(listener);
		},
		() => statusVersion,
		() => 0,
	);
	return modStatus.get(key);
}

/** A question for the person that a mod's call waits on (shown by ModDialogs). */
export type ModQuestion =
	| { readonly kind: "send"; readonly modName: string; readonly text: string }
	| { readonly kind: "host"; readonly modName: string; readonly host: string };

let question: {
	readonly ask: ModQuestion;
	readonly answer: (yes: boolean) => void;
} | null = null;
const questionListeners = new Set<() => void>();
const queue: { ask: ModQuestion; answer: (yes: boolean) => void }[] = [];
function showNext() {
	question = queue.shift() ?? null;
	for (const listener of questionListeners) listener();
}
/** A site question already waiting: a second frame of the same mod waits for the same answer. */
const waitingHosts = new Map<string, Promise<boolean>>();
export const modQuestions = {
	ask(ask: ModQuestion) {
		const hostKey = ask.kind === "host" ? `${ask.modName}\n${ask.host}` : null;
		const waiting = hostKey ? waitingHosts.get(hostKey) : undefined;
		if (waiting) return waiting;
		const answer = new Promise<boolean>((resolve) => {
			queue.push({ ask, answer: resolve });
			if (!question) showNext();
		});
		if (hostKey) {
			waitingHosts.set(hostKey, answer);
			void answer.finally(() => waitingHosts.delete(hostKey));
		}
		return answer;
	},
	answer(yes: boolean) {
		question?.answer(yes);
		showNext();
	},
};
export function useModQuestion() {
	return useSyncExternalStore(
		(listener) => {
			questionListeners.add(listener);
			return () => questionListeners.delete(listener);
		},
		() => question?.ask ?? null,
		() => null,
	);
}
