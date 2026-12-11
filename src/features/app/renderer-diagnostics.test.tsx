import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	BLANK_CHAT_AFTER_MS,
	chatLooksBlank,
	createBlankChatWatch,
} from "./blank-chat-watch";
import { ChatErrorBoundary, ChatRecoverCard } from "./chat-error-boundary";
import {
	chatKindOf,
	lastUiAction,
	noteUiAction,
	reportBlankChat,
	reportRendererError,
	resetRendererDiagnostics,
	startRendererDiagnostics,
} from "./renderer-diagnostics";

const CHAT = "7039b1f9-2fc1-4745-ae4f-5d71685d82b1";

/** A page inside the desktop app: the bridge, a path, and window events. */
function page(options: { bridge?: boolean } = {}) {
	const report = vi.fn();
	const listeners = new Map<string, (event: unknown) => void>();
	vi.stubGlobal("window", {
		location: { pathname: `/thread/${CHAT}` },
		ytimesyDesktop: {
			version: 99,
			...(options.bridge === false ? {} : { diagnostics: { report } }),
		},
		addEventListener: (name: string, listener: (event: unknown) => void) =>
			listeners.set(name, listener),
		removeEventListener: (name: string) => listeners.delete(name),
	});
	return { report, listeners };
}

beforeEach(() => resetRendererDiagnostics());
afterEach(() => vi.unstubAllGlobals());

describe("the page's reports to the desktop app", () => {
	it("a caught error goes as its class, frame lines, the path and the last action", () => {
		const { report } = page();
		noteUiAction("queued-remove");
		const error = new TypeError("the chat said: my secret plan");
		error.stack = `TypeError: the chat said: my secret plan\n    at QueuedMessage (https://ytimesy.com/assets/index-a.js:1:2)`;
		expect(reportRendererError(error)).toBe(true);
		expect(report).toHaveBeenCalledWith({
			type: "error",
			errorClass: "TypeError",
			stack: "    at QueuedMessage (https://ytimesy.com/assets/index-a.js:1:2)",
			route: `/thread/${CHAT}`,
			action: "queued-remove",
		});
		expect(JSON.stringify(report.mock.calls)).not.toContain("secret");
		// The same problem again is not reported twice.
		expect(reportRendererError(error)).toBe(false);
		expect(report).toHaveBeenCalledTimes(1);
	});

	it("a blank chat goes as its kind and the last action, no content", () => {
		const { report } = page();
		noteUiAction("queued-send");
		expect(reportBlankChat("imported")).toBe(true);
		expect(report).toHaveBeenCalledWith({
			type: "chat-blank",
			chatKind: "imported",
			action: "queued-send",
			route: `/thread/${CHAT}`,
		});
	});

	it("in a browser, or an app without the method, nothing is reported and nothing throws", () => {
		page({ bridge: false });
		expect(reportRendererError(new Error("x"))).toBe(false);
		expect(reportBlankChat("cloud")).toBe(false);
		vi.unstubAllGlobals();
		expect(reportRendererError(new Error("x"))).toBe(false);
	});

	it("window errors and unhandled rejections are reported; a failed resource load is not", () => {
		const { report, listeners } = page();
		const stop = startRendererDiagnostics();
		listeners.get("error")?.({ error: undefined });
		expect(report).not.toHaveBeenCalled();
		listeners.get("error")?.({ error: new RangeError("a") });
		listeners.get("unhandledrejection")?.({ reason: new SyntaxError("b") });
		expect(report.mock.calls.map(([sent]) => sent.errorClass)).toEqual([
			"RangeError",
			"SyntaxError",
		]);
		stop();
		expect(listeners.size).toBe(0);
	});

	it("a page reports at most twenty problems", () => {
		const { report } = page();
		for (let n = 0; n < 40; n++) {
			const error = new Error("x");
			error.stack = `Error: x\n    at f${n} (https://ytimesy.com/assets/a.js:${n}:1)`;
			reportRendererError(error);
		}
		expect(report).toHaveBeenCalledTimes(20);
	});

	it("names the chat's kind from this computer's own list entry", () => {
		expect(chatKindOf(null)).toBe("cloud");
		expect(
			chatKindOf({ imported: { from: "Claude Code" }, folder: "/x" }),
		).toBe("imported");
		expect(chatKindOf({ localOnly: true })).toBe("local-only");
		expect(chatKindOf({ folder: "/x", projectId: null })).toBe("local-only");
		expect(chatKindOf({ folder: "/x", projectId: "p" })).toBe("local-first");
		expect(chatKindOf({ localOnly: true, movedToCloud: true })).toBe("cloud");
	});
});

describe("the blank-chat check", () => {
	const shown = {
		chatId: CHAT,
		viewIsChats: true,
		timelineMounted: true,
		composerMounted: true,
	};
	it("a chat is blank when its view is another's, or neither transcript nor composer is there", () => {
		expect(chatLooksBlank(shown)).toBe(false);
		expect(chatLooksBlank({ ...shown, timelineMounted: false })).toBe(false);
		expect(
			chatLooksBlank({
				...shown,
				timelineMounted: false,
				composerMounted: false,
			}),
		).toBe(true);
		// What the server's empty draft left: a composer, and a view that names no chat.
		expect(chatLooksBlank({ ...shown, viewIsChats: false })).toBe(true);
		// No chat selected (a new chat's draft) is never blank.
		expect(
			chatLooksBlank({ ...shown, chatId: undefined, viewIsChats: false }),
		).toBe(false);
	});

	it("tells once per chat, only after three seconds blank without a break", () => {
		const watch = createBlankChatWatch();
		const blank = { ...shown, viewIsChats: false };
		expect(watch.look(blank, 0)).toBeNull();
		expect(watch.look(blank, BLANK_CHAT_AFTER_MS - 1)).toBeNull();
		// It showed again: the clock starts over.
		expect(watch.look(shown, BLANK_CHAT_AFTER_MS)).toBeNull();
		expect(watch.look(blank, 4000)).toBeNull();
		expect(watch.look(blank, 4000 + BLANK_CHAT_AFTER_MS)).toBe(CHAT);
		expect(watch.look(blank, 60_000)).toBeNull();
		// Another chat has its own clock and its own one report.
		const other = { ...blank, chatId: "other" };
		expect(watch.look(other, 60_000)).toBeNull();
		expect(watch.look(other, 60_000 + BLANK_CHAT_AFTER_MS)).toBe("other");
	});
});

describe("the chat view's error boundary", () => {
	it("shows one short line and Reload chat in place of the view", () => {
		const html = renderToStaticMarkup(<ChatRecoverCard onReload={() => {}} />);
		expect(html).toContain("This chat hit a problem.");
		expect(html).toContain("Reload chat");
		expect(html).toContain('role="alert"');
		expect(html).toContain("data-chat-recover");
	});

	it("a render error switches to the card and is reported; Reload chat renders the view again", () => {
		const { report } = page();
		noteUiAction("queued-remove");
		expect(ChatErrorBoundary.getDerivedStateFromError()).toEqual({
			failed: true,
		});
		const onReload = vi.fn();
		const boundary = new ChatErrorBoundary({
			chatKey: CHAT,
			onReload,
			children: <p>the chat</p>,
		});
		expect(renderToStaticMarkup(boundary.render() as ReactElement)).toBe(
			"<p>the chat</p>",
		);
		boundary.componentDidCatch(new TypeError("secret text"));
		expect(report).toHaveBeenCalledWith(
			expect.objectContaining({
				type: "error",
				errorClass: "TypeError",
				action: "queued-remove",
			}),
		);
		boundary.state = { failed: true };
		expect(renderToStaticMarkup(boundary.render() as ReactElement)).toContain(
			"This chat hit a problem.",
		);
		const setState = vi
			.spyOn(boundary, "setState")
			.mockImplementation(() => {});
		boundary.reload();
		expect(setState).toHaveBeenCalledWith({ failed: false });
		expect(onReload).toHaveBeenCalledTimes(1);
		expect(lastUiAction()).toBe("reload-chat");
		// Another chat starts clean; the same chat keeps the card.
		setState.mockClear();
		boundary.componentDidUpdate({ chatKey: CHAT });
		expect(setState).not.toHaveBeenCalled();
		boundary.componentDidUpdate({ chatKey: "another-chat" });
		expect(setState).toHaveBeenCalledWith({ failed: false });
	});
});
