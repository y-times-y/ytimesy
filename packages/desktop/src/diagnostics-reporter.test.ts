import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	choiceAllowsReports,
	crashUploadAllowed,
	createDiagnosticsReporter,
	logSummary,
	QUEUE_SIZE,
	RING_SIZE,
	readSavedChoice,
	saveChoice,
} from "./diagnostics-reporter.ts";

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-diag-"));

function setup(options: { allowed?: boolean; fetch?: typeof fetch } = {}) {
	const dir = temp();
	const state = { allowed: options.allowed ?? false };
	const fetchMock = vi.fn(
		options.fetch ??
			(async (url: string | URL | Request) =>
				String(url).endsWith("/token")
					? Response.json({ token: "2026-12.abc" })
					: new Response("{}", { status: 202 })),
	);
	const reporter = createDiagnosticsReporter({
		dir,
		appVersion: "desktop-0.1.0",
		platform: "darwin",
		osRelease: "25.5.0",
		arch: "arm64",
		origin: "https://ytimesy.test",
		consent: () => state.allowed,
		fetch: fetchMock as unknown as typeof fetch,
		now: () => Date.parse("2026-12-02T10:00:00Z"),
		autoFlush: false,
	});
	return { dir, state, fetchMock, reporter };
}

const failure = () => {
	const error = new TypeError("secret chat text: refactor payroll for Alice");
	error.stack = `TypeError: secret chat text\n    at runTurn (/Users/het/ytimesy.app/Contents/Resources/app.asar/dist/main.cjs:9:3)`;
	return error;
};

describe("the consent gate", () => {
	it("makes no network call when sharing is off, and still records the local log", async () => {
		const { reporter, fetchMock, dir } = setup({ allowed: false });
		reporter.record("desktop-main", { type: "error", error: failure() });
		reporter.record("desktop-renderer", {
			type: "crash",
			reason: "oom",
			exitCode: 9,
		});
		await reporter.flush();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(reporter.log()).toHaveLength(2);
		expect(reporter.queued()).toBe(0);
		expect(fs.existsSync(path.join(dir, "diagnostics-queue.json"))).toBe(false);
		// The log is on disk and a new run reads it back.
		expect(
			JSON.parse(
				fs.readFileSync(path.join(dir, "diagnostics-log.json"), "utf8"),
			),
		).toHaveLength(2);
	});

	it("posts a scrubbed event, with its token, when sharing is on", async () => {
		const { reporter, fetchMock } = setup({ allowed: true });
		reporter.record("desktop-main", { type: "error", error: failure() });
		await reporter.flush();
		const [tokenCall, ingestCall] = fetchMock.mock.calls;
		expect(String(tokenCall?.[0])).toBe(
			"https://ytimesy.test/api/diagnostics/token",
		);
		expect(String(ingestCall?.[0])).toBe(
			"https://ytimesy.test/api/diagnostics/ingest",
		);
		const init = ingestCall?.[1] as RequestInit;
		expect((init.headers as Record<string, string>).authorization).toBe(
			"Bearer 2026-12.abc",
		);
		const body = String(init.body);
		expect(body).not.toContain("payroll");
		expect(body).not.toContain("Alice");
		expect(body).not.toContain("/Users");
		expect(JSON.parse(body).events[0]).toMatchObject({
			surface: "desktop-main",
			errorClass: "TypeError",
			frames: [{ file: "dist/main.cjs", fn: "runTurn" }],
		});
		expect(reporter.queued()).toBe(0);
	});

	it("discards what is queued when the choice turns off", async () => {
		const { reporter, fetchMock, state } = setup({ allowed: true });
		reporter.record("desktop-main", { type: "error", error: failure() });
		expect(reporter.queued()).toBe(1);
		state.allowed = false;
		await reporter.flush();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(reporter.queued()).toBe(0);
		expect(reporter.log()).toHaveLength(1);
	});

	it("keeps events queued while the server is unreachable, bounded, and sends them later", async () => {
		let up = false;
		const { reporter } = setup({
			allowed: true,
			fetch: async (url) => {
				if (!up) throw new Error("offline");
				return String(url).endsWith("/token")
					? Response.json({ token: "t.t" })
					: new Response("{}", { status: 202 });
			},
		});
		for (let i = 0; i < QUEUE_SIZE + 20; i++)
			reporter.record("desktop-main", { type: "error", error: failure() });
		await reporter.flush();
		expect(reporter.queued()).toBe(QUEUE_SIZE);
		up = true;
		await reporter.flush();
		expect(reporter.queued()).toBe(0);
	});

	it("drops a batch the server refuses for good instead of looping", async () => {
		const { reporter } = setup({
			allowed: true,
			fetch: async (url) =>
				String(url).endsWith("/token")
					? Response.json({ token: "t.t" })
					: new Response("{}", { status: 400 }),
		});
		reporter.record("desktop-main", { type: "error", error: failure() });
		await reporter.flush();
		expect(reporter.queued()).toBe(0);
	});

	it("renews a rejected token once", async () => {
		let ingests = 0;
		const { reporter, fetchMock } = setup({
			allowed: true,
			fetch: async (url) => {
				if (String(url).endsWith("/token"))
					return Response.json({ token: `2026-12.${ingests}` });
				ingests++;
				return new Response("{}", { status: ingests === 1 ? 401 : 202 });
			},
		});
		reporter.record("desktop-main", { type: "error", error: failure() });
		await reporter.flush();
		expect(reporter.queued()).toBe(0);
		expect(
			fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/token")),
		).toHaveLength(2);
	});
});

describe("the local log and install id", () => {
	it("is a ring of the last events", () => {
		const { reporter } = setup();
		for (let i = 0; i < RING_SIZE + 5; i++)
			reporter.record("desktop-runner", { type: "runner-failed" });
		expect(reporter.log()).toHaveLength(RING_SIZE);
	});

	it("keeps one random install id that is not an account or computer name", () => {
		const { reporter, dir } = setup();
		const again = createDiagnosticsReporter({
			dir,
			appVersion: "x",
			platform: "darwin",
			osRelease: "1",
			arch: "arm64",
			origin: "https://ytimesy.test",
			consent: () => false,
		});
		expect(again.installId()).toBe(reporter.installId());
		expect(reporter.installId()).toMatch(/^[0-9a-f-]{36}$/);
		expect(reporter.installId()).not.toContain(os.hostname());
	});

	it("reads the usage choice: only an explicit allow sends", () => {
		expect(choiceAllowsReports("allowed")).toBe(true);
		for (const value of ["declined", null, undefined, "", true, "ALLOWED"])
			expect(choiceAllowsReports(value)).toBe(false);
		const dir = temp();
		expect(readSavedChoice(dir)).toBe(false);
		saveChoice(dir, true);
		expect(readSavedChoice(dir)).toBe(true);
	});

	it("uploads crash dumps only after an explicit yes", () => {
		expect(crashUploadAllowed(true, "token")).toBe(true);
		// First run (no choice reads as off), a no, or no token: nothing is sent.
		expect(crashUploadAllowed(readSavedChoice(temp()), "token")).toBe(false);
		expect(crashUploadAllowed(false, "token")).toBe(false);
		expect(crashUploadAllowed(true, null)).toBe(false);
	});

	it("makes no network call and queues nothing before a yes", async () => {
		const { reporter, fetchMock } = setup();
		reporter.record("desktop-main", { type: "error", error: failure() });
		await reporter.flush();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(reporter.queued()).toBe(0);
		// The local log still holds it, on this computer only.
		expect(reporter.log()).toHaveLength(1);
	});

	it("summarises the log without content", () => {
		const { reporter } = setup();
		reporter.record("desktop-main", { type: "error", error: failure() });
		const text = logSummary(reporter.log());
		expect(text).toContain("desktop-main");
		expect(text).toContain("TypeError");
		expect(text).not.toContain("payroll");
		expect(logSummary([])).toContain("No problems");
		expect(reporter.logText()).not.toContain("payroll");
	});
});
