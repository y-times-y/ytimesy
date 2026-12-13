import { describe, expect, it } from "vitest";
import type { BrowserLine } from "#/domain/remote-channel";
import { remoteBrowser } from "./remote-browser";

/**
 * The Browser tab of a chat on another computer: pictures of the chat's page
 * in the app's built-in browser there as it changes, and, with Control
 * browser, clicks and keys sent back in order, what was done while one send
 * was on its way going together in the next.
 */
const CHAT = "22222222-2222-4222-8222-222222222222";
type Call = { m: string; [key: string]: unknown };

function server(watches: (string | unknown[])[]) {
	const calls: Call[] = [];
	let watched = 0;
	let gate: Promise<void> = Promise.resolve();
	let release = () => undefined as void;
	const fetcher = (async (_url: string, init: RequestInit) => {
		const call = (JSON.parse(String(init.body)) as { request: { call: Call } })
			.request.call;
		calls.push(call);
		if (call.m === "browser.watch") {
			const answer = watches[watched++];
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
		if (call.m === "browser.control" && call.on === "refuse")
			return Response.json({ error: "x" }, { status: 403 });
		if (call.m === "browser.input") await gate;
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
const frame = (data: string, at = 1): BrowserLine => ({
	kind: "frame",
	at,
	mime: "image/jpeg",
	data,
	width: 1200,
	height: 800,
	url: "https://example.com/",
	title: "Example",
});

describe("the built-in browser on another computer", () => {
	it("shows each picture as it comes, and watches again when a stream ends", async () => {
		const s = server([
			[{ t: "delta", data: frame("A") }, { t: "end" }],
			[
				{ t: "delta", data: { kind: "ping" } },
				{ t: "delta", data: frame("B") },
			],
		]);
		const browser = remoteBrowser({ chatId: CHAT }, s.fetcher, {
			reopenMs: 0,
		});
		const seen: string[] = [];
		const stop = browser.watch({
			onLine: (line) =>
				seen.push(line.kind === "frame" ? line.data : line.kind),
			onEnd: () => seen.push("end"),
		});
		await settle();
		expect(seen).toEqual(["A", "B"]);
		stop();
	});

	it("watches again when the computer's connection was replaced mid-stream (the app reconnects)", async () => {
		const s = server([
			[
				{ t: "delta", data: frame("A") },
				{ t: "error", code: "device-disconnected" },
			],
			[{ t: "delta", data: frame("B") }],
		]);
		const browser = remoteBrowser({ chatId: CHAT }, s.fetcher, {
			reopenMs: 0,
		});
		const seen: string[] = [];
		const stop = browser.watch({
			onLine: (line) =>
				seen.push(line.kind === "frame" ? line.data : line.kind),
			onEnd: (_why, code) => seen.push(`end ${code}`),
		});
		await settle();
		expect(seen).toEqual(["A", "B"]);
		stop();
	});

	it("says what to grant when the computer refuses", async () => {
		const s = server(["scope-browser"]);
		const browser = remoteBrowser({ chatId: CHAT }, s.fetcher, {
			reopenMs: 0,
		});
		const ends: string[] = [];
		browser.watch({ onLine: () => undefined, onEnd: (why) => ends.push(why) });
		await settle();
		expect(ends).toEqual([
			"Allow Control browser for this browser on your computer.",
		]);
	});

	it("sends clicks and keys in order; what was done meanwhile goes together", async () => {
		const s = server([]);
		const browser = remoteBrowser({ chatId: CHAT }, s.fetcher, {
			reopenMs: 0,
		});
		s.hold();
		browser.input({ type: "click", x: 1, y: 2 });
		browser.input({ type: "text", text: "h" });
		browser.input({ type: "text", text: "i" });
		browser.input({ type: "key", key: "Enter" });
		await settle();
		s.release();
		await settle();
		expect(s.calls.filter((call) => call.m === "browser.input")).toEqual([
			{ m: "browser.input", events: [{ type: "click", x: 1, y: 2 }] },
			{
				m: "browser.input",
				events: [
					{ type: "text", text: "hi" },
					{ type: "key", key: "Enter" },
				],
			},
		]);
	});

	it("takes control, goes somewhere and hands back", async () => {
		const s = server([]);
		const browser = remoteBrowser({ chatId: CHAT }, s.fetcher, {
			reopenMs: 0,
		});
		await browser.control(true);
		await browser.navigate("example.org");
		await browser.control(false);
		expect(s.calls).toEqual([
			{ m: "browser.control", on: true },
			{ m: "browser.navigate", url: "example.org" },
			{ m: "browser.control", on: false },
		]);
	});
});
