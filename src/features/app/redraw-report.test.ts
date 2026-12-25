import { afterEach, expect, it, vi } from "vitest";
import { reportRedraw } from "./redraw-report";

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it("logs the components around the difference, cut short, and still reports React's own error", () => {
	const logged = vi.spyOn(console, "error").mockImplementation(() => {});
	const reported = vi.fn();
	vi.stubGlobal("reportError", reported);
	const error = new Error("Minified React error #418");
	reportRedraw(error, {
		componentStack: `\n    at aside\n    at section\n${"x".repeat(5_000)}`,
	});
	expect(reported.mock.calls).toEqual([[error]]);
	expect(logged.mock.calls[0]?.[0]).toBe("[redraw]");
	expect(logged.mock.calls[0]?.[1]).toContain("at aside\n    at section");
	expect(String(logged.mock.calls[0]?.[1]).length).toBe(1_500);
});
