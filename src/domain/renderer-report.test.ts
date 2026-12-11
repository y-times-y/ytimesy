import { describe, expect, it } from "vitest";
import {
	buildDiagnosticEvent,
	fingerprintOf,
	parseDiagnosticEvent,
	routeName,
} from "./diagnostics-event";
import {
	createReportLimiter,
	errorClassName,
	frameLines,
	parseRendererReport,
	rendererErrorReport,
} from "./renderer-report";

const SECRET =
	"my password is hunter2 and the file is /Users/sam/notes/plan.md";
const context = {
	surface: "desktop-renderer" as const,
	appVersion: "desktop-0.2.0-beta.2",
	platform: "darwin",
	osVersion: "25.5.0",
	arch: "arm64",
	installId: "11111111-2222-4333-8444-555555555555",
	now: 1_800_000_000_000,
};

function thrown() {
	const error = new TypeError(SECRET);
	error.stack = [
		`TypeError: ${SECRET}`,
		`    and a second line of it: at home (/Users/sam/notes/plan.md:1:2)`,
		"    at QueuedMessage (https://ytimesy.com/assets/index-abc123.js:10:32150)",
		"    at renderRow (https://ytimesy.com/assets/index-abc123.js:10:76649)",
		"    at Object.other (https://cdn.example.com/lib.js:1:1)",
		"    at /Users/sam/code/app/src/secret-file.ts:4:2",
	].join("\n");
	return error;
}

describe("a render error reported by the page", () => {
	it("leaves the page as a class and frame lines: never the message", () => {
		const report = rendererErrorReport(
			thrown(),
			"/thread/7039b1f9-2fc1-4745-ae4f-5d71685d82b1",
			"queued-remove",
		);
		expect(report.type).toBe("error");
		expect(report.errorClass).toBe("TypeError");
		expect(report.action).toBe("queued-remove");
		expect(JSON.stringify(report)).not.toContain("hunter2");
		expect(JSON.stringify(report)).not.toContain("password");
		for (const line of (report.stack ?? "").split("\n"))
			expect(line).toMatch(/^\s*at\s/);
	});

	it("becomes an event with our own frames, the route's name and the action", async () => {
		const report = parseRendererReport(
			rendererErrorReport(
				thrown(),
				"/thread/7039b1f9-2fc1-4745-ae4f-5d71685d82b1",
				"queued-remove",
			),
		);
		if (!report) throw new Error("expected a report");
		const event = buildDiagnosticEvent(context, report);
		expect(parseDiagnosticEvent(event).ok).toBe(true);
		expect(event).toMatchObject({
			surface: "desktop-renderer",
			type: "error",
			errorClass: "TypeError",
			appVersion: "desktop-0.2.0-beta.2",
			route: "/thread/:x",
			action: "queued-remove",
		});
		// Our bundle's frames only: no other origin, no path on the person's disk.
		expect(event.frames).toEqual([
			{
				file: "assets/index-abc123.js",
				line: 10,
				col: 32150,
				fn: "QueuedMessage",
			},
			{ file: "assets/index-abc123.js", line: 10, col: 76649, fn: "renderRow" },
		]);
		const text = JSON.stringify(event);
		for (const leak of [
			"hunter2",
			"password",
			"sam",
			"plan.md",
			"secret-file",
			"7039b1f9",
		])
			expect(text).not.toContain(leak);
		expect(await fingerprintOf(event)).toMatch(/^[0-9a-f]{24}$/);
	});

	it("a class name that is a sentence, and a thrown string, carry nothing", () => {
		expect(errorClassName({ name: SECRET })).toBe("NonError");
		expect(
			errorClassName(Object.assign(new Error("x"), { name: SECRET })),
		).toBe("Error");
		expect(rendererErrorReport(SECRET, undefined, "none")).toEqual({
			type: "error",
			errorClass: "NonError",
			action: "none",
		});
		expect(frameLines(SECRET)).toBe("");
	});
});

describe("a report as the app receives it (the page is not trusted)", () => {
	it("keeps fixed words only and drops everything else", () => {
		const report = parseRendererReport({
			type: "chat-blank",
			chatKind: "imported",
			action: "queued-send",
			route: "/thread/7039b1f9-2fc1-4745-ae4f-5d71685d82b1?token=abc",
			stack: `Error: ${SECRET}\n    at x (https://ytimesy.com/assets/a.js:1:2)`,
			errorClass: SECRET,
			message: SECRET,
			text: SECRET,
		});
		expect(report).toEqual({
			type: "chat-blank",
			chatKind: "imported",
			action: "queued-send",
			route: "/thread/7039b1f9-2fc1-4745-ae4f-5d71685d82b1?token=abc",
		});
		const event = buildDiagnosticEvent(context, report ?? { type: "error" });
		expect(parseDiagnosticEvent(event).ok).toBe(true);
		expect(event).toMatchObject({
			type: "chat-blank",
			errorClass: "ChatBlankError",
			chatKind: "imported",
			action: "queued-send",
			route: "/thread/:x",
			frames: [],
		});
		expect(JSON.stringify(event)).not.toContain("hunter2");
		expect(JSON.stringify(event)).not.toContain("token");
	});

	it("refuses another type, a word outside the lists, and a non-object", () => {
		expect(parseRendererReport({ type: "crash" })).toBeNull();
		expect(parseRendererReport("chat-blank")).toBeNull();
		expect(parseRendererReport(null)).toBeNull();
		expect(
			parseRendererReport({
				type: "chat-blank",
				chatKind: SECRET,
				action: SECRET,
			}),
		).toEqual({ type: "chat-blank" });
		// Words outside the lists never reach an event, whoever builds it.
		const event = buildDiagnosticEvent(context, {
			type: "chat-blank",
			chatKind: SECRET,
			action: SECRET,
		});
		expect(event).not.toHaveProperty("chatKind");
		expect(event).not.toHaveProperty("action");
	});

	it("a blank chat counts per chat kind and action; older events keep their fingerprint", async () => {
		const blank = (action: string) =>
			buildDiagnosticEvent(context, {
				type: "chat-blank",
				chatKind: "imported",
				action,
			});
		expect(await fingerprintOf(blank("queued-remove"))).not.toBe(
			await fingerprintOf(blank("queued-send")),
		);
		const crash = buildDiagnosticEvent(context, {
			type: "crash",
			reason: "oom",
			processType: "renderer",
		});
		// The value before this change (type, reason, process type, surface, major version).
		expect(await fingerprintOf(crash)).toBe("d668351bfd25097aac8963e3");
	});

	it("the thread route keeps its name", () => {
		expect(routeName("/thread/7039b1f9-2fc1-4745-ae4f-5d71685d82b1")).toBe(
			"/thread/:x",
		);
	});

	it("a page that throws in a loop is cut off, then allowed again", () => {
		const allowed = createReportLimiter(3, 1000);
		expect([0, 1, 2, 3, 4].map((t) => allowed(t))).toEqual([
			true,
			true,
			true,
			false,
			false,
		]);
		expect(allowed(1500)).toBe(true);
	});
});
