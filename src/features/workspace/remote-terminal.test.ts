import { describe, expect, it } from "vitest";
import type { TerminalPanelEvent } from "#/domain/desktop-bridge";
import { STREAM_RETRIES, streamRetryDelay } from "./remote-chat-access";
import { remoteTerminal } from "./remote-terminal";

/**
 * The Terminal tab of a chat on another computer: the same bridge shape as
 * the app's own (TerminalPanelBridge), over the web's channel. Output comes
 * on one stream with offsets; a stream that ends is opened again from the
 * offset the page has, so nothing shows twice; keystrokes typed while one
 * send is on its way go together in the next; a refusal is one plain line.
 */
const CHAT = "22222222-2222-4222-8222-222222222222";
const DEVICE = "11111111-1111-4111-8111-111111111111";

type Call = { m: string; [key: string]: unknown };

/** A fake server: `stream` answers each terminal.open in turn; inputs wait on `gate`. */
function server(streams: (string | unknown[])[]) {
	const calls: Call[] = [];
	let opened = 0;
	let gate: Promise<void> = Promise.resolve();
	let release = () => undefined as void;
	const fetcher = (async (_url: string, init: RequestInit) => {
		const body = JSON.parse(String(init.body)) as {
			request: { call: Call };
		};
		const call = body.request.call;
		calls.push(call);
		if (call.m === "terminal.open") {
			const answer = streams[opened++];
			if (answer === undefined)
				return new Promise<Response>((_, reject) =>
					init.signal?.addEventListener("abort", () =>
						reject(new DOMException("aborted", "AbortError")),
					),
				);
			if (typeof answer === "string")
				return Response.json({ error: answer }, { status: 403 });
			return new Response(
				answer.map((line) => `${JSON.stringify(line)}\n`).join(""),
			);
		}
		if (call.m === "terminal.input") await gate;
		return new Response(`${JSON.stringify({ t: "end" })}\n`);
	}) as typeof fetch;
	return {
		calls,
		fetcher,
		hold() {
			gate = new Promise<void>((resolve) => {
				release = resolve;
			});
		},
		release: () => release(),
	};
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const delta = (line: unknown) => ({ t: "delta", data: line });

function events(bridge: ReturnType<typeof remoteTerminal>) {
	const seen: TerminalPanelEvent[] = [];
	bridge.onEvent((event) => seen.push(event));
	return seen;
}

describe("a terminal on another computer", () => {
	it("streams the shell's output, and opens again from its offset when a stream ends", async () => {
		const s = server([
			[
				delta({ kind: "data", at: 0, data: "$ " }),
				delta({ kind: "data", at: 2, data: "ls\r\n" }),
				{ t: "end" },
			],
			[
				delta({ kind: "data", at: 6, data: "a.ts\r\n" }),
				delta({ kind: "ping" }),
			],
		]);
		const bridge = remoteTerminal(
			{ chatId: CHAT, deviceId: DEVICE },
			s.fetcher,
			{ reopenMs: 0 },
		);
		const seen = events(bridge);
		await bridge.open({ folder: "x", sessionId: CHAT, cols: 80, rows: 24 });
		await settle();
		expect(
			seen.map((event) => event.kind === "data" && event.data).join(""),
		).toBe("$ ls\r\na.ts\r\n");
		const opens = s.calls.filter((call) => call.m === "terminal.open");
		expect(opens[0]).toEqual({ m: "terminal.open", cols: 80, rows: 24 });
		expect(opens[1]).toEqual({
			m: "terminal.open",
			cols: 80,
			rows: 24,
			from: 6,
		});
		bridge.close(CHAT);
	});

	it("never shows output twice, and starts over when the computer forgot the page's offset", async () => {
		const s = server([
			[
				delta({ kind: "data", at: 0, data: "abc" }),
				delta({ kind: "data", at: 1, data: "bcd" }),
				delta({ kind: "reset" }),
				delta({ kind: "data", at: 50, data: "zz" }),
			],
		]);
		const bridge = remoteTerminal({ chatId: CHAT }, s.fetcher, {
			reopenMs: 0,
		});
		const seen = events(bridge);
		await bridge.open({ folder: "x", sessionId: CHAT, cols: 80, rows: 24 });
		await settle();
		expect(seen).toEqual([
			{ chatId: CHAT, kind: "data", data: "abc" },
			{ chatId: CHAT, kind: "data", data: "d" },
			{ chatId: CHAT, kind: "data", data: "\u001bc" },
			{ chatId: CHAT, kind: "data", data: "zz" },
		]);
		bridge.close(CHAT);
	});

	it("keystrokes typed while one send is on its way go together in the next", async () => {
		const s = server([[delta({ kind: "data", at: 0, data: "$ " })]]);
		const bridge = remoteTerminal({ chatId: CHAT }, s.fetcher, {
			reopenMs: 0,
		});
		await bridge.open({ folder: "x", sessionId: CHAT, cols: 80, rows: 24 });
		s.hold();
		bridge.write(CHAT, "e");
		bridge.write(CHAT, "c");
		bridge.write(CHAT, "h");
		bridge.write(CHAT, "o\r");
		await settle();
		s.release();
		await settle();
		const inputs = s.calls.filter((call) => call.m === "terminal.input");
		expect(inputs).toEqual([
			{ m: "terminal.input", data: "e" },
			{ m: "terminal.input", data: "cho\r" },
		]);
		bridge.close(CHAT);
	});

	it("rides out the app restarting its connection: off for a moment, then back, from the page's offset", async () => {
		const s = server([
			[
				delta({ kind: "data", at: 0, data: "$ " }),
				{ t: "error", code: "device-disconnected" },
			],
			"computer-off",
			"computer-off",
			[delta({ kind: "data", at: 2, data: "back" })],
		]);
		const bridge = remoteTerminal({ chatId: CHAT }, s.fetcher, {
			reopenMs: 0,
		});
		const seen = events(bridge);
		await bridge.open({ folder: "x", sessionId: CHAT, cols: 80, rows: 24 });
		await settle();
		expect(seen).toEqual([
			{ chatId: CHAT, kind: "data", data: "$ " },
			{ chatId: CHAT, kind: "data", data: "back" },
		]);
		bridge.close(CHAT);
	});

	it("waits longer each time it opens a stream again, up to 5 s", () => {
		expect(
			Array.from({ length: STREAM_RETRIES }, (_, i) =>
				streamRetryDelay(500, i + 1),
			),
		).toEqual([500, 1000, 2000, 4000, 5000, 5000, 5000, 5000, 5000, 5000]);
	});

	it("says what to grant when the computer refuses", async () => {
		const s = server(["scope-terminal"]);
		const bridge = remoteTerminal({ chatId: CHAT }, s.fetcher, {
			reopenMs: 0,
		});
		await expect(
			bridge.open({ folder: "x", sessionId: CHAT, cols: 80, rows: 24 }),
		).rejects.toThrow("Allow Terminal for this browser on your computer.");
	});

	it("ends with the computer's reason when the browser is revoked there", async () => {
		const s = server([
			[
				delta({ kind: "data", at: 0, data: "$ " }),
				{ t: "error", code: "revoked" },
			],
		]);
		const bridge = remoteTerminal({ chatId: CHAT }, s.fetcher, {
			reopenMs: 0,
		});
		const seen = events(bridge);
		await bridge.open({ folder: "x", sessionId: CHAT, cols: 80, rows: 24 });
		await settle();
		expect(seen.at(-1)).toEqual({
			chatId: CHAT,
			kind: "exit",
			code: null,
			reason: "Your computer stopped this browser's access.",
		});
		expect(s.calls.filter((call) => call.m === "terminal.open")).toHaveLength(
			1,
		);
	});

	it("a page that comes back reads the shell's output from its start, and leaving stops reading without ending the shell", async () => {
		const s = server([
			[delta({ kind: "data", at: 0, data: "$ " }), { t: "end" }],
			[delta({ kind: "data", at: 0, data: "$ " })],
		]);
		const bridge = remoteTerminal({ chatId: CHAT }, s.fetcher, {
			reopenMs: 10_000,
		});
		await bridge.open({ folder: "x", sessionId: CHAT, cols: 80, rows: 24 });
		await settle();
		bridge.detach?.(CHAT);
		await bridge.open({ folder: "x", sessionId: CHAT, cols: 80, rows: 24 });
		await settle();
		expect(s.calls).toEqual([
			{ m: "terminal.open", cols: 80, rows: 24 },
			{ m: "terminal.open", cols: 80, rows: 24 },
		]);
	});

	it("tells the shell's end, and Close ends the shell on the computer", async () => {
		const s = server([[delta({ kind: "exit", code: 0 })]]);
		const bridge = remoteTerminal({ chatId: CHAT }, s.fetcher, {
			reopenMs: 0,
		});
		const seen = events(bridge);
		await bridge.open({ folder: "x", sessionId: CHAT, cols: 80, rows: 24 });
		await settle();
		expect(seen).toEqual([{ chatId: CHAT, kind: "exit", code: 0 }]);
		bridge.close(CHAT);
		await settle();
		expect(s.calls.at(-1)).toEqual({ m: "terminal.close" });
	});
});
