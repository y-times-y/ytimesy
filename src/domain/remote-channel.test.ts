import { describe, expect, it } from "vitest";
import {
	CHANNEL_OPS,
	CHANNEL_WRITE_MAX_CHARS,
	channelOpOf,
	channelRequest,
	DEFAULT_SCOPES,
	isRiskyScope,
	normalizeScopes,
	parseChannelRequest,
	scopeOf,
} from "./remote-channel";

describe("the channel's requests", () => {
	it("accepts the calls it knows and nothing else", () => {
		expect(parseChannelRequest({ v: 1, call: { m: "hello" } })).toEqual({
			v: 1,
			call: { m: "hello" },
		});
		expect(
			parseChannelRequest({ v: 1, call: { m: "files.read", path: "a/b.ts" } }),
		).not.toBeNull();
		expect(parseChannelRequest({ v: 1, call: { m: "shell.exec" } })).toBeNull();
		expect(
			parseChannelRequest({ v: 1, call: { m: "files.read", path: "" } }),
		).toBeNull();
		// No extra fields ride along.
		expect(
			parseChannelRequest({
				v: 1,
				call: { m: "files.list", folder: "/etc" },
			}),
		).toBeNull();
		expect(parseChannelRequest("not json")).toBeNull();
	});

	it("caps a file's text the browser may write", () => {
		const big = "x".repeat(CHANNEL_WRITE_MAX_CHARS + 1);
		expect(
			channelRequest.safeParse({
				v: 1,
				call: {
					m: "files.write",
					path: "a.txt",
					text: big,
					base: { overwrite: true },
				},
			}).success,
		).toBe(false);
	});

	it("names the scope each call needs: reading is Read, saving is Edit", () => {
		expect(scopeOf({ m: "hello" })).toBe("read");
		expect(scopeOf({ m: "files.list" })).toBe("read");
		expect(scopeOf({ m: "files.read", path: "a" })).toBe("read");
		expect(scopeOf({ m: "diff" })).toBe("read");
		expect(
			scopeOf({
				m: "files.write",
				path: "a",
				text: "",
				base: { overwrite: true },
			}),
		).toBe("edit");
	});

	it("sends one-shot calls on the channel op, a terminal's output on watch and its keystrokes on input", () => {
		expect(channelOpOf({ m: "files.list" })).toBe("channel");
		expect(channelOpOf({ m: "terminal.open", cols: 80, rows: 24 })).toBe(
			"watch",
		);
		expect(channelOpOf({ m: "terminal.input", data: "ls\r" })).toBe("input");
		expect(channelOpOf({ m: "terminal.resize", cols: 80, rows: 24 })).toBe(
			"input",
		);
		expect(channelOpOf({ m: "terminal.close" })).toBe("channel");
		expect(CHANNEL_OPS).toEqual(["channel", "watch", "input"]);
	});

	it("every terminal call needs Terminal", () => {
		for (const call of [
			{ m: "terminal.open", cols: 80, rows: 24 },
			{ m: "terminal.input", data: "x" },
			{ m: "terminal.resize", cols: 80, rows: 24 },
			{ m: "terminal.close" },
		] as const)
			expect(scopeOf(call)).toBe("terminal");
	});

	it("bounds a terminal's size and a keystroke burst", () => {
		expect(
			parseChannelRequest({
				v: 1,
				call: { m: "terminal.open", cols: 0, rows: 24 },
			}),
		).toBeNull();
		expect(
			parseChannelRequest({
				v: 1,
				call: { m: "terminal.input", data: "x".repeat(70_000) },
			}),
		).toBeNull();
	});

	it("watching the built-in browser is reading; taking it over, its input and going somewhere need Control browser", () => {
		expect(scopeOf({ m: "browser.watch" })).toBe("read");
		expect(channelOpOf({ m: "browser.watch" })).toBe("watch");
		expect(scopeOf({ m: "browser.control", on: true })).toBe("browser");
		expect(channelOpOf({ m: "browser.control", on: true })).toBe("channel");
		const input = {
			m: "browser.input" as const,
			events: [{ type: "click" as const, x: 10, y: 20 }],
		};
		expect(scopeOf(input)).toBe("browser");
		expect(channelOpOf(input)).toBe("input");
		expect(scopeOf({ m: "browser.navigate", url: "https://example.com" })).toBe(
			"browser",
		);
	});

	it("takes only known, bounded browser input", () => {
		const parse = (events: unknown[]) =>
			parseChannelRequest({ v: 1, call: { m: "browser.input", events } });
		expect(
			parse([
				{ type: "click", x: 1, y: 2 },
				{ type: "scroll", x: 1, y: 2, dx: 0, dy: 120 },
				{ type: "key", key: "Enter" },
				{ type: "text", text: "hello" },
			]),
		).not.toBeNull();
		expect(parse([])).toBeNull();
		expect(parse([{ type: "eval", code: "1" }])).toBeNull();
		expect(parse([{ type: "click", x: -1, y: 2 }])).toBeNull();
		expect(
			parse(Array.from({ length: 101 }, () => ({ type: "key", key: "a" }))),
		).toBeNull();
		expect(
			parseChannelRequest({
				v: 1,
				call: { m: "browser.navigate", url: "x".repeat(3000) },
			}),
		).toBeNull();
	});
});

describe("scopes", () => {
	it("a newly allowed browser reads and chats, as today's Allow does", () => {
		expect(DEFAULT_SCOPES).toEqual(["read", "chat"]);
		expect(normalizeScopes(undefined)).toEqual(["read", "chat"]);
	});

	it("keeps only known scopes, once each, and Read always", () => {
		expect(normalizeScopes(["edit", "edit", "bogus", "chat"])).toEqual([
			"read",
			"chat",
			"edit",
		]);
	});

	it("Edit, Terminal and Control browser are the ones granted one by one", () => {
		expect(isRiskyScope("read")).toBe(false);
		expect(isRiskyScope("chat")).toBe(false);
		expect(isRiskyScope("edit")).toBe(true);
		expect(isRiskyScope("terminal")).toBe(true);
		expect(isRiskyScope("browser")).toBe(true);
	});
});
