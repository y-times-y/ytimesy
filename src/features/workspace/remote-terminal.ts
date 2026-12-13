import type {
	TerminalPanelBridge,
	TerminalPanelEvent,
} from "#/domain/desktop-bridge";
import {
	CHANNEL_INPUT_MAX_CHARS,
	type ChannelCall,
	type TerminalLine,
} from "#/domain/remote-channel";
import {
	callComputer,
	type Line,
	openComputerStream,
	type RemoteChat,
	RemoteRefused,
	STREAM_RETRIES,
	streamRetries,
	streamRetryDelay,
} from "./remote-chat-access";

/**
 * The Terminal tab of a chat on another computer of the person: a shell on
 * that computer in the chat's folder, through the app there over the web's
 * channel (src/domain/remote-channel.ts), with the same shape as the app's
 * own Terminal bridge so the tab is the same.
 *
 * Output comes on one stream, each chunk with its offset in the shell's
 * output; the computer ends a stream after a few megabytes (or the network
 * drops it) and it is opened again from the offset the page has, so nothing
 * shows twice. Keystrokes go on the channel's input lane, one send at a time:
 * what is typed while one is on its way goes together in the next.
 */
export function remoteTerminal(
	chat: RemoteChat,
	fetcher: typeof fetch = (...args) => fetch(...args),
	options: { reopenMs?: number } = {},
): TerminalPanelBridge {
	const reopenMs = options.reopenMs ?? 500;
	const listeners = new Set<(event: TerminalPanelEvent) => void>();
	const tell = (event: TerminalPanelEvent) => {
		for (const listener of listeners) listener(event);
	};
	let size = { cols: 80, rows: 24 };
	/** Offset just past what the page has shown (null: nothing yet, or starting over). */
	let offset: number | null = null;
	let stream: AbortController | null = null;
	let ended = false;
	let failures = 0;

	const call = (body: ChannelCall) => callComputer(chat, body, fetcher);

	const take = (line: TerminalLine) => {
		if (line.kind === "data") {
			const end = line.at + line.data.length;
			if (offset !== null && end <= offset) return;
			const data =
				offset !== null && line.at < offset
					? line.data.slice(offset - line.at)
					: line.data;
			offset = end;
			failures = 0;
			if (data) tell({ chatId: chat.chatId, kind: "data", data });
			return;
		}
		if (line.kind === "reset") {
			// The computer no longer has what the page has: start the screen over.
			offset = null;
			tell({ chatId: chat.chatId, kind: "data", data: "\u001bc" });
			return;
		}
		if (line.kind === "exit") {
			ended = true;
			tell({ chatId: chat.chatId, kind: "exit", code: line.code });
		}
	};

	const start = (controller: AbortController) =>
		openComputerStream(
			chat,
			{
				m: "terminal.open",
				cols: size.cols,
				rows: size.rows,
				...(offset !== null ? { from: offset } : {}),
			},
			fetcher,
			controller.signal,
		);

	/** Reads the stream, and opens it again from the page's offset each time it ends, until the shell or the computer ends it. */
	const pump = async (
		first: AsyncGenerator<Line>,
		controller: AbortController,
	) => {
		let lines: AsyncGenerator<Line> | null = first;
		while (!controller.signal.aborted && !ended) {
			try {
				lines ??= await start(controller);
				for await (const line of lines)
					if (line.t === "delta") take(line.data as TerminalLine);
			} catch (failure) {
				if (controller.signal.aborted || ended) return;
				const code =
					failure instanceof RemoteRefused ? failure.code : "unavailable";
				// The computer said no (revoked, the scope taken back): that is the end.
				if (!streamRetries(code) || ++failures > STREAM_RETRIES) {
					ended = true;
					tell({
						chatId: chat.chatId,
						kind: "exit",
						code: null,
						reason:
							failure instanceof RemoteRefused
								? failure.message
								: "Your computer is not reachable here yet.",
					});
					return;
				}
			}
			lines = null;
			if (controller.signal.aborted || ended) return;
			// The stream ended (its size, the network, an app reconnecting): again.
			await new Promise((resolve) =>
				setTimeout(resolve, streamRetryDelay(reopenMs, failures)),
			);
		}
	};

	/** Keystrokes typed while one send is on its way. */
	let typed = "";
	let sending = false;
	const sendTyped = async () => {
		if (sending || !typed) return;
		sending = true;
		const data = typed.slice(0, CHANNEL_INPUT_MAX_CHARS);
		typed = typed.slice(data.length);
		try {
			await call({ m: "terminal.input", data });
		} catch {
			// A keystroke that did not arrive is not retried (it could run twice).
		} finally {
			sending = false;
		}
		void sendTyped();
	};

	let sizeWanted: { cols: number; rows: number } | null = null;
	let resizing = false;
	const sendSize = async () => {
		if (resizing || !sizeWanted) return;
		resizing = true;
		const wanted = sizeWanted;
		sizeWanted = null;
		try {
			await call({ m: "terminal.resize", ...wanted });
		} catch {
			// The next resize or open sends the size again.
		} finally {
			resizing = false;
		}
		void sendSize();
	};

	return {
		async open(input) {
			size = { cols: input.cols, rows: input.rows };
			stream?.abort();
			const controller = new AbortController();
			stream = controller;
			ended = false;
			failures = 0;
			// A fresh screen: the computer sends what it kept of the output so far.
			offset = null;
			// A refusal (no Terminal scope, an older app) throws here, in its words.
			const lines = await start(controller);
			void pump(lines, controller);
			return { replay: "" };
		},
		write(_sessionId, data) {
			if (ended) return;
			typed += data;
			void sendTyped();
		},
		resize(_sessionId, cols, rows) {
			if (cols === size.cols && rows === size.rows) return;
			size = { cols, rows };
			if (ended) return;
			sizeWanted = size;
			void sendSize();
		},
		detach() {
			// The page shows another chat: stop reading; the shell runs on there.
			stream?.abort();
			stream = null;
		},
		close() {
			stream?.abort();
			stream = null;
			ended = true;
			offset = null;
			void call({ m: "terminal.close" }).catch(() => undefined);
		},
		onEvent(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}

/** One terminal per chat on this page, whatever re-renders (its offset and typing live in it). */
const terminals = new Map<string, TerminalPanelBridge>();
export function remoteTerminalFor(chat: RemoteChat): TerminalPanelBridge {
	const key = `${chat.deviceId ?? "placed"}|${chat.chatId}`;
	let found = terminals.get(key);
	if (!found) {
		if (terminals.size >= 32) terminals.clear();
		found = remoteTerminal(chat);
		terminals.set(key, found);
	}
	return found;
}
