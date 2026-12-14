import { describe, expect, it, vi } from "vitest";
import { relayAppQuietFailures } from "./quiet-failure-app";

describe("the desktop app's own failures, relayed by the page", () => {
	it("each failure the app hands over is reported like the page's own, with fixed words only", () => {
		let listener: ((failure: unknown) => void) | undefined;
		const stop = vi.fn();
		const report = vi.fn();
		const off = relayAppQuietFailures(
			{
				onQuietFailure: (next) => {
					listener = next;
					return stop;
				},
			},
			report,
		);
		listener?.({
			kind: "tool-failed",
			control: "tool:run_code",
			field: "invalid-input",
			process: "runner",
		});
		listener?.({
			kind: "main-error",
			field: "uncaught-exception",
			errorClass: "TypeError",
			process: "main",
			message: "secret text",
		});
		expect(report.mock.calls.map((call) => call[0])).toEqual([
			{
				kind: "tool-failed",
				control: "tool:run_code",
				field: "invalid-input",
				process: "runner",
			},
			{
				kind: "main-error",
				field: "uncaught-exception",
				error: { name: "TypeError" },
				process: "main",
			},
		]);
		off();
		expect(stop).toHaveBeenCalled();
	});

	it("only the app's own kinds: a page kind or junk is dropped", () => {
		let listener: ((failure: unknown) => void) | undefined;
		const report = vi.fn();
		relayAppQuietFailures(
			{
				onQuietFailure: (next) => {
					listener = next;
					return () => undefined;
				},
			},
			report,
		);
		listener?.({ kind: "no-effect", control: "send", process: "main" });
		listener?.("main-error");
		listener?.(null);
		expect(report).not.toHaveBeenCalled();
	});

	it("an older app without the channel: nothing to relay", () => {
		expect(relayAppQuietFailures({}, vi.fn())()).toBeUndefined();
		expect(relayAppQuietFailures(null, vi.fn())()).toBeUndefined();
	});
});
