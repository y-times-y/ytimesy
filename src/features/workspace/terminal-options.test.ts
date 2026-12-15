import { afterEach, describe, expect, it } from "vitest";
import { TERMINAL_OPTIONS, terminalTheme } from "./terminal-options";

const tokens: Record<string, string> = {
	"--app-terminal-bg": "rgba(250, 250, 248, 1)",
	"--app-terminal-text": "rgba(30, 30, 30, 1)",
	"--app-ansi-1": "rgba(200, 40, 40, 1)",
	"--app-ansi-12": "rgba(40, 90, 200, 1)",
};
const read = (token: string) => tokens[token] ?? null;

const page = (on: boolean) =>
	Object.assign(globalThis, {
		document: {
			documentElement: { dataset: on ? { customization: "on" } : {} },
		},
	});

describe("the terminal's colours", () => {
	afterEach(() => page(false));

	it("are the built-in ones while customization is off", () => {
		expect(terminalTheme(read)).toEqual(TERMINAL_OPTIONS.theme);
	});

	it("take the theme's tokens while it is on", () => {
		page(true);
		expect(terminalTheme(read)).toEqual({
			...TERMINAL_OPTIONS.theme,
			background: "rgba(250, 250, 248, 1)",
			foreground: "rgba(30, 30, 30, 1)",
			cursor: "rgba(30, 30, 30, 1)",
			red: "rgba(200, 40, 40, 1)",
			brightBlue: "rgba(40, 90, 200, 1)",
		});
	});
});
