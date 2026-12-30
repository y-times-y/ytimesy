import { describe, expect, it } from "vitest";
import { TERMINAL_PAGE } from "@/generated/terminal-page";
import { base64Of, typedKeys, withControl } from "@/lib/terminal-keys";

describe("typing into the terminal", () => {
	it("sends what is new", () => {
		expect(typedKeys("", "l")).toBe("l");
		expect(typedKeys("l", "ls")).toBe("s");
		expect(typedKeys("ls", "ls")).toBe("");
	});
	it("takes back what the keyboard took back or corrected", () => {
		expect(typedKeys("ls", "l")).toBe("\x7f");
		expect(typedKeys("gti ", "git ")).toBe("\x7f\x7f\x7fit ");
		expect(typedKeys("a👍", "a")).toBe("\x7f");
	});
	it("sends pasted lines as Enter", () => {
		expect(typedKeys("", "a\nb")).toBe("a\rb");
	});
	it("sends only the new line's keys after Enter", () => {
		expect(typedKeys("echo hello", "echo hello\n")).toBe("\r");
		expect(typedKeys("echo hello\n", "echo hello\nc")).toBe("c");
	});
	it("holds Ctrl for one key", () => {
		expect(withControl("c")).toBe("\x03");
		expect(withControl("D")).toBe("\x04");
		expect(withControl("[")).toBe("\x1b");
		expect(withControl("1")).toBe("1");
	});
});

describe("drawing the terminal", () => {
	it("carries output of any size and any bytes to the page", () => {
		const bytes = Uint8Array.from({ length: 100_000 }, (_, at) => at % 256);
		expect(new Uint8Array(Buffer.from(base64Of(bytes), "base64"))).toEqual(bytes);
	});
	it("loads nothing from the network", () => {
		expect(TERMINAL_PAGE).not.toMatch(/<(?:script|link|img)[^>]*(?:src|href)=/);
		expect(TERMINAL_PAGE.match(/<\/script>/g)).toHaveLength(3);
	});
});
