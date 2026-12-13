import {
	BROWSER_INPUT_MAX_EVENTS,
	type BrowserInputEvent,
	type BrowserLine,
} from "#/domain/remote-channel";
import {
	callComputer,
	openComputerStream,
	type RemoteChat,
	RemoteRefused,
	STREAM_RETRIES,
	streamRetries,
	streamRetryDelay,
} from "./remote-chat-access";

/**
 * The Browser tab of a chat on another computer of the person: the chat's
 * page in the app's built-in browser there, over the web's channel
 * (src/domain/remote-channel.ts). Watching shows a picture each time the
 * page changes; with Control browser granted on that computer, Take control
 * sends clicks, wheel turns, keys and text, one send at a time: what was done
 * while one is on its way goes together in the next, in order.
 */
export function remoteBrowser(
	chat: RemoteChat,
	fetcher: typeof fetch = (...args) => fetch(...args),
	options: { reopenMs?: number } = {},
) {
	const reopenMs = options.reopenMs ?? 500;
	const call = (body: Parameters<typeof callComputer>[1]) =>
		callComputer(chat, body, fetcher);

	let queued: BrowserInputEvent[] = [];
	let sending = false;
	const sendQueued = async () => {
		if (sending || !queued.length) return;
		sending = true;
		const events = queued.slice(0, BROWSER_INPUT_MAX_EVENTS);
		queued = queued.slice(events.length);
		try {
			await call({ m: "browser.input", events });
		} catch {
			// An input that did not arrive is not sent again (it could act twice).
		} finally {
			sending = false;
		}
		void sendQueued();
	};

	return {
		/**
		 * Watches the page until stopped: each line as it comes; `onEnd` with
		 * the computer's reason when it says no (or stops being reachable).
		 */
		watch(handlers: {
			onLine: (line: BrowserLine) => void;
			onEnd: (reason: string, code: string) => void;
		}) {
			const controller = new AbortController();
			let failures = 0;
			const run = async () => {
				while (!controller.signal.aborted) {
					try {
						const lines = await openComputerStream(
							chat,
							{ m: "browser.watch" },
							fetcher,
							controller.signal,
						);
						for await (const line of lines)
							if (line.t === "delta") {
								failures = 0;
								const data = line.data as BrowserLine;
								if (data.kind !== "ping") handlers.onLine(data);
							}
					} catch (failure) {
						if (controller.signal.aborted) return;
						const code =
							failure instanceof RemoteRefused ? failure.code : "unavailable";
						if (!streamRetries(code) || ++failures > STREAM_RETRIES) {
							handlers.onEnd(
								failure instanceof RemoteRefused
									? failure.message
									: "Your computer is not reachable here yet.",
								code,
							);
							return;
						}
					}
					// The stream ended (its size, the network): watch again.
					await new Promise((resolve) =>
						setTimeout(resolve, streamRetryDelay(reopenMs, failures)),
					);
				}
			};
			void run();
			return () => controller.abort();
		},
		/** Take control of the page (on) or hand it back; a refusal throws in its words. */
		async control(on: boolean) {
			await call({ m: "browser.control", on });
		},
		/** One click, wheel turn, key or text, queued in order. */
		input(event: BrowserInputEvent) {
			const last = queued.at(-1);
			// Letters typed while a send is out go as one piece of text.
			if (event.type === "text" && last?.type === "text")
				queued[queued.length - 1] = {
					type: "text",
					text: `${last.text}${event.text}`.slice(0, 4096),
				};
			else queued.push(event);
			void sendQueued();
		},
		async navigate(url: string) {
			await call({ m: "browser.navigate", url });
		},
	};
}

export type RemoteBrowserAccess = ReturnType<typeof remoteBrowser>;

/** One per chat on this page, whatever re-renders. */
const browsers = new Map<string, RemoteBrowserAccess>();
export function remoteBrowserFor(chat: RemoteChat): RemoteBrowserAccess {
	const key = `${chat.deviceId ?? "placed"}|${chat.chatId}`;
	let found = browsers.get(key);
	if (!found) {
		if (browsers.size >= 32) browsers.clear();
		found = remoteBrowser(chat);
		browsers.set(key, found);
	}
	return found;
}
