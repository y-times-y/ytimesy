import {
	CHANNEL_MESSAGES,
	CHANNEL_VERSION,
	type ChannelCall,
} from "#/domain/remote-channel";
import type { FileChangeEntry } from "#/domain/session-item";
import type {
	LocalChatFiles,
	LocalSaveBase,
	LocalSaveResult,
} from "./local-chat-files";

/**
 * The browser's end of the web's channel to the app on a computer
 * (src/domain/remote-channel.ts): the right panel of a chat that runs on
 * another computer of the person uses the same Files and Diff as the app on
 * that computer, over `/api/local-live/channel`. The computer decides every
 * call by this browser's scopes; a refusal is one short line.
 */
export const LIVE_CHANNEL_URL = "/api/local-live/channel";

/** Server refusals before the stream, in the page's words. */
const SERVER_MESSAGES: Record<string, string> = {
	"computer-gone": "This computer is no longer paired.",
	"not-local": "This chat does not run on a computer.",
	"bad-request": "Your computer could not do that.",
	...CHANNEL_MESSAGES,
};

export class RemoteRefused extends Error {
	readonly refusal = true;
	constructor(readonly code: string) {
		super(
			SERVER_MESSAGES[code] ??
				CHANNEL_MESSAGES[code] ??
				"It did not work. Try again.",
		);
	}
}

/**
 * Whether a live stream (a terminal's output, the browser's pictures) that
 * ended this way is opened again: the network or the relay's limits, not the
 * computer saying no.
 */
export function streamRetries(code: string) {
	return (
		code === "unavailable" ||
		// The app's connection was replaced (it reconnects at once).
		code === "device-disconnected" ||
		code === "computer-off" ||
		code === "idle" ||
		code === "slow-viewer" ||
		code === "slow-computer" ||
		code === "too-large" ||
		code === "busy"
	);
}

/**
 * Tries before a live stream gives up, waiting longer each time (about 40 s
 * in all): an app that restarts its runner is back on its connection within
 * that, and the page shows the computer's reason only after.
 */
export const STREAM_RETRIES = 10;
export function streamRetryDelay(baseMs: number, failures: number) {
	return Math.min(5_000, baseMs * 2 ** Math.max(0, failures - 1));
}

/** Which chat, and the computer when the page knows it (a local-only user's chat). */
export type RemoteChat = {
	readonly chatId: string;
	readonly deviceId?: string;
};

export type Line = { t: string; data?: unknown; code?: string };

async function* lines(body: ReadableStream<Uint8Array>): AsyncGenerator<Line> {
	const decoder = new TextDecoder();
	const reader = body.getReader();
	let buffered = "";
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (value) buffered += decoder.decode(value, { stream: true });
			for (
				let at = buffered.indexOf("\n");
				at >= 0;
				at = buffered.indexOf("\n")
			) {
				const line = buffered.slice(0, at);
				buffered = buffered.slice(at + 1);
				if (line) yield JSON.parse(line) as Line;
			}
			if (done) return;
		}
	} finally {
		await reader.cancel().catch(() => undefined);
	}
}

/**
 * Opens one call: the stream's lines as they come (`delta` lines of a
 * stream, then `result`), ending at `end`; a refusal throws RemoteRefused.
 * An app from before the channel answers `bad-request` itself: `old-app`.
 */
export async function* openComputerCall(
	chat: RemoteChat,
	call: ChannelCall,
	fetcher: typeof fetch = (...args) => fetch(...args),
	signal?: AbortSignal,
): AsyncGenerator<Line> {
	yield* await openComputerStream(chat, call, fetcher, signal);
}

/**
 * Like openComputerCall, in two steps: resolves once the computer's stream
 * started (a refusal before it throws here), then reads its lines.
 */
export async function openComputerStream(
	chat: RemoteChat,
	call: ChannelCall,
	fetcher: typeof fetch = (...args) => fetch(...args),
	signal?: AbortSignal,
): Promise<AsyncGenerator<Line>> {
	const response = await fetcher(LIVE_CHANNEL_URL, {
		method: "POST",
		credentials: "same-origin",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			chatId: chat.chatId,
			...(chat.deviceId ? { deviceId: chat.deviceId } : {}),
			request: { v: CHANNEL_VERSION, call },
		}),
		...(signal ? { signal } : {}),
	});
	if (response.status !== 200 || !response.body) {
		const body = (await response.json().catch(() => ({}))) as {
			error?: string;
		};
		throw new RemoteRefused(body.error ?? "unavailable");
	}
	const body = response.body;
	return (async function* () {
		for await (const line of lines(body)) {
			if (line.t === "error")
				throw new RemoteRefused(
					line.code === "bad-request"
						? "old-app"
						: (line.code ?? "unavailable"),
				);
			if (line.t === "end") return;
			yield line;
		}
		if (!signal?.aborted) throw new RemoteRefused("unavailable");
	})();
}

/** One call's result (the `result` line's data). */
export async function callComputer(
	chat: RemoteChat,
	call: ChannelCall,
	fetcher: typeof fetch = (...args) => fetch(...args),
): Promise<unknown> {
	let data: unknown;
	for await (const line of openComputerCall(chat, call, fetcher))
		if (line.t === "result") data = line.data;
	return data;
}

/** The Files and Diff tabs' worktree on another computer, through the app there. */
export function remoteChatFiles(
	chat: RemoteChat,
	fetcher: typeof fetch = (...args) => fetch(...args),
): LocalChatFiles {
	const ask = (call: ChannelCall) => callComputer(chat, call, fetcher);
	return {
		// Only keys the page's caches: the computer works the folder out itself.
		folder: `computer:${chat.deviceId ?? "placed"}`,
		sessionId: chat.chatId,
		access: {
			remote: true,
			list: async () =>
				(await ask({ m: "files.list" })) as {
					paths: string[];
					truncated: boolean;
				},
			read: async (path) =>
				(await ask({ m: "files.read", path })) as Awaited<
					ReturnType<NonNullable<LocalChatFiles["access"]>["read"]>
				>,
			write: async (path: string, text: string, base: LocalSaveBase) =>
				(await ask({
					m: "files.write",
					path,
					text,
					base,
				})) as LocalSaveResult,
			changes: async () =>
				((await ask({ m: "diff" })) as readonly FileChangeEntry[]) ?? [],
		},
	};
}
