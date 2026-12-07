import { afterEach, expect, it } from "vitest";
import {
	buildDiagnosticEvent,
	errorClassOf,
} from "../../domain/diagnostics-event";
import {
	noteLocalTurnFailure,
	setLocalFailureSink,
} from "./local-failure-sink";

afterEach(() => setLocalFailureSink(null));

it("hands a failed turn's error to the local sink and nothing happens without one", () => {
	noteLocalTurnFailure(new RangeError("x"));
	const seen: unknown[] = [];
	setLocalFailureSink((error) => seen.push(error));
	const error = new RangeError("Request payload too large.");
	noteLocalTurnFailure(error);
	expect(seen).toEqual([error]);
});

it("a failing sink never changes how the turn ends", () => {
	setLocalFailureSink(() => {
		throw new Error("disk full");
	});
	expect(() => noteLocalTurnFailure(new Error("x"))).not.toThrow();
});

it("the recorded event carries the class and none of the text", () => {
	const error = new RangeError(
		"Request payload too large: sk-live-secret /Users/me/file",
	);
	const event = buildDiagnosticEvent(
		{
			surface: "desktop-runner",
			appVersion: "1.0.0",
			platform: "darwin",
			osVersion: "25.0",
			arch: "arm64",
			installId: "00000000-0000-4000-8000-000000000001",
			now: 1,
		},
		{ type: "runner-failed", errorClass: errorClassOf(error) },
	);
	expect(event.errorClass).toBe("RangeError");
	expect(JSON.stringify(event)).not.toMatch(/secret|Users|payload/);
});
