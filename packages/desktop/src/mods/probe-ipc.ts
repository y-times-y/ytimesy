import { CHANNELS } from "../channels.ts";

/** What a call the hidden probe window will not make answers (the page ignores it: self-check-host.ts). */
export const PROBE_REFUSAL = "The preview window does not do this";

/** The only calls the hidden probe window may make: read the mods folder and the local chats, listen to its changes, say what the app is. */
export const PROBE_INVOKE: ReadonlySet<string> = new Set([
	CHANNELS.modsRead,
	CHANNELS.appInfo,
	// Reading the local chat store (never writing), so a thread draws its messages.
	CHANNELS.chatsList,
	CHANNELS.chatsPage,
	CHANNELS.chatsSince,
	CHANNELS.chatsDetail,
	CHANNELS.chatsBlob,
	// Status reads a thread draws from (the same answers the visible window gets).
	CHANNELS.localStatus,
	CHANNELS.chatsState,
	CHANNELS.updateState,
	CHANNELS.localCliToolsStatus,
	CHANNELS.computerBanner,
	CHANNELS.localMemoryRead,
]);
export const PROBE_LISTEN: ReadonlySet<string> = new Set([
	CHANNELS.modsChanged,
]);

// biome-ignore lint/suspicious/noExplicitAny: Electron's own listener type.
type Listener = (event: any, ...args: any[]) => void;
export type RendererIpc = {
	invoke(channel: string, ...args: unknown[]): Promise<unknown>;
	send(channel: string, ...args: unknown[]): void;
	on(channel: string, listener: Listener): unknown;
	removeListener(channel: string, listener: Listener): unknown;
};

/**
 * The preload's ipc for the hidden probe window (probe-window.ts): it renders
 * the page and reads the mods folder, nothing else. Calls that would start
 * work (a chat, a computer, the browser, a write) are refused here, sends are
 * dropped, and the main process's broadcasts (live turn progress, status)
 * are never listened to. The main process refuses the same calls again
 * (main.ts fromApp), so the page cannot get around this.
 */
export const probeRefused: string[] = [];
export function probeIpc(real: RendererIpc): RendererIpc {
	return {
		invoke: (channel, ...args) => {
			if (PROBE_INVOKE.has(channel)) return real.invoke(channel, ...args);
			probeRefused.push(channel);
			return Promise.reject(new Error(`${PROBE_REFUSAL} (${channel}).`));
		},
		send: () => undefined,
		on: (channel, listener) =>
			PROBE_LISTEN.has(channel) ? real.on(channel, listener) : undefined,
		removeListener: (channel, listener) =>
			PROBE_LISTEN.has(channel)
				? real.removeListener(channel, listener)
				: undefined,
	};
}

type HandleIpc = {
	handle(
		channel: string,
		listener: (event: { sender: never }, ...args: never[]) => unknown,
	): void;
};

/**
 * Every ipc handler the main process registers from now on refuses a call
 * from the hidden probe window unless the channel is one it may make
 * (PROBE_INVOKE): the main-side half of probeIpc.
 */
export function guardProbeHandlers(
	ipc: HandleIpc,
	isProbe: (sender: never) => boolean,
) {
	const handle = ipc.handle.bind(ipc);
	ipc.handle = (channel, listener) =>
		handle(channel, (event, ...args) => {
			if (isProbe(event.sender) && !PROBE_INVOKE.has(channel))
				throw new Error(`${PROBE_REFUSAL} (${channel}).`);
			return (listener as (...a: unknown[]) => unknown)(event, ...args);
		});
}
