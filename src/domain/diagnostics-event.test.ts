import { describe, expect, it } from "vitest";
import {
	buildDiagnosticEvent,
	DIAGNOSTIC_EVENT_MAX_BYTES,
	fingerprintOf,
	majorVersion,
	ownBundleFile,
	parseDiagnosticEvent,
	routeName,
	scrubStack,
} from "./diagnostics-event";

const context = {
	surface: "desktop-main" as const,
	appVersion: "desktop-1.4.2",
	platform: "darwin",
	osVersion: "25.5.0",
	arch: "arm64",
	installId: "5c1f0d6e-2b8a-4c77-9a0e-1d2f3a4b5c6d",
	now: 1_800_000_000_000,
};

/** Strings that look like what must never leave the computer. */
const SECRETS = [
	"please refactor my_secret_project payroll.xlsx for Alice Johnson",
	"/Users/alice/Documents/private-novel/chapter1.md",
	"C:\\Users\\Alice Johnson\\Desktop\\taxes-2026.pdf",
	"https://example.com/callback?code=abc123&access_token=sk-live-9f8e7d",
	"https://user:hunter2@internal.example.com/db",
	"sk-proj-ABCDEF0123456789abcdef0123456789",
	"ghp_0123456789abcdefghijklmnopqrstuvwxyz",
	"Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature",
	"AKIAIOSFODNN7EXAMPLE",
	"my password is correct-horse-battery-staple",
	"alice@example.com",
	"SELECT * FROM chats WHERE title = 'divorce lawyer'",
];

function raw(message: string) {
	const error = new Error(message);
	error.stack = `Error: ${message}\n    at runTurn (/Users/hetpatel/Library/ytimesy.app/Contents/Resources/app.asar/dist/main.cjs:120:7)\n    at leak (/Users/hetpatel/${message}/proj/secret.ts:1:1)\n    at Object.<anonymous> (/Users/hetpatel/proj/node_modules/foo/index.js:5:5)\n    at node:internal/process/task_queues:95:5`;
	return error;
}

describe("the scrubber", () => {
	for (const secret of SECRETS) {
		it(`lets nothing of "${secret.slice(0, 30)}" through`, () => {
			const event = buildDiagnosticEvent(
				{ ...context, appVersion: "1.0.0" },
				{
					type: "error",
					error: raw(secret),
					route: `/projects/${secret}?q=${secret}#${secret}`,
					reason: secret,
					processType: secret,
					errorClass: secret,
				},
			);
			const text = JSON.stringify(event);
			for (const piece of secret
				.split(/[\s/\\?&=:@]+/)
				.filter((part) => part.length > 5))
				expect(text).not.toContain(piece);
			expect(text).not.toContain("alice");
			expect(text).not.toContain("Users");
			expect(text).not.toContain("node_modules");
			expect(parseDiagnosticEvent(event).ok).toBe(true);
		});
	}

	it("an error whose NAME is a message falls back to Error", () => {
		const error = new Error("x");
		error.name = SECRETS[0] as string;
		expect(
			buildDiagnosticEvent(context, { type: "error", error }).errorClass,
		).toBe("Error");
		expect(
			buildDiagnosticEvent(context, {
				type: "error",
				error: "a thrown string with chat text",
			}).errorClass,
		).toBe("NonError");
	});

	it("keeps our own frames and drops everyone else's", () => {
		const frames = scrubStack(raw("boom").stack);
		expect(frames).toEqual([
			{ file: "dist/main.cjs", line: 120, col: 7, fn: "runTurn" },
		]);
	});

	it("reduces paths to our bundle", () => {
		expect(ownBundleFile("file:///Users/a/app.asar/dist/main.cjs")).toBe(
			"dist/main.cjs",
		);
		expect(
			ownBundleFile("C:\\Users\\Bob\\AppData\\app.asar\\dist\\main.cjs"),
		).toBe("dist/main.cjs");
		expect(
			ownBundleFile("https://ytimesy.com/assets/index-abc.js?x=secret"),
		).toBe("assets/index-abc.js");
		expect(ownBundleFile("https://evil.example/assets/a.js")).toBeNull();
		expect(ownBundleFile("/Users/bob/notes/todo.js")).toBeNull();
		expect(ownBundleFile("node:internal/x")).toBeNull();
		expect(ownBundleFile("index.js")).toBe("index.js");
		expect(ownBundleFile("/opt/x/node_modules/y/dist/a.js")).toBeNull();
	});

	it("never keeps a file of the person's own project, even one under src/ or dist/", () => {
		// A frame from code in a folder the person works in (not our bundle).
		expect(
			ownBundleFile("/Users/ada/shop-app/src/billing/charge.ts"),
		).toBeNull();
		expect(ownBundleFile("/Users/ada/shop-app/dist/server.js")).toBeNull();
		expect(ownBundleFile("/Users/ada/shop-app/assets/logo.js")).toBeNull();
		expect(
			ownBundleFile("C:\\Users\\Ada\\work\\shop-app\\src\\charge.ts"),
		).toBeNull();
		// Ours still reduce: the packaged app, and the desktop bundle in a development run.
		expect(
			ownBundleFile(
				"/Applications/ytimesy.app/Contents/Resources/app.asar/dist/main.cjs",
			),
		).toBe("dist/main.cjs");
		expect(
			ownBundleFile("/Users/dev/cloud/packages/desktop/dist/local-runner.cjs"),
		).toBe("dist/local-runner.cjs");
	});

	it("collapses ids in route names", () => {
		expect(routeName("/projects/ytimesy-28/chats/0f9c2a?token=abc#x")).toBe(
			"/projects/:x/:x/:x",
		);
		expect(routeName("https://ytimesy.com/api/diagnostics/ingest?x=1")).toBe(
			"/api/diagnostics/ingest",
		);
		expect(routeName("/my private folder/x")).toBe("/:x/:x");
		expect(routeName(5)).toBeUndefined();
	});

	it("never exceeds the size cap", () => {
		const event = buildDiagnosticEvent(context, {
			type: "error",
			stack: Array.from(
				{ length: 500 },
				(_, i) => `    at f${i} (app.asar/dist/a.js:${i}:1)`,
			).join("\n"),
		});
		expect(event.frames.length).toBeLessThanOrEqual(8);
		expect(JSON.stringify(event).length).toBeLessThan(
			DIAGNOSTIC_EVENT_MAX_BYTES,
		);
	});

	it("never throws on hostile input", () => {
		const hostile = {
			get stack(): never {
				throw new Error("no");
			},
		};
		expect(() =>
			buildDiagnosticEvent(context, { type: "error", error: hostile }),
		).not.toThrow();
		expect(() =>
			buildDiagnosticEvent(
				{ ...context, installId: "../../etc" },
				{ type: "crash" },
			),
		).not.toThrow();
	});
});

describe("the ingest validation", () => {
	const good = buildDiagnosticEvent(context, {
		type: "crash",
		reason: "oom",
		exitCode: 9,
	});
	it("accepts a built event", () => {
		expect(parseDiagnosticEvent(good).ok).toBe(true);
	});
	it("rejects unknown fields (a message, a url, env)", () => {
		for (const extra of [
			{ message: "hi" },
			{ url: "https://a.b/?q=1" },
			{ env: { A: "b" } },
			{ breadcrumbs: [] },
		])
			expect(parseDiagnosticEvent({ ...good, ...extra })).toEqual({
				ok: false,
				reason: "invalid",
			});
		expect(
			parseDiagnosticEvent({
				...good,
				os: { ...good.os, hostname: "Het-MacBook" },
			}).ok,
		).toBe(false);
		expect(
			parseDiagnosticEvent({ ...good, frames: [{ file: "/Users/x/a.js" }] }).ok,
		).toBe(false);
		expect(parseDiagnosticEvent({ ...good, surface: "other" }).ok).toBe(false);
	});
	it("rejects an event over 8 KB", () => {
		expect(parseDiagnosticEvent({ ...good, junk: "x".repeat(9000) })).toEqual({
			ok: false,
			reason: "too-large",
		});
	});
});

describe("the fingerprint", () => {
	const base = { type: "error" as const, error: raw("one") };
	it("is stable across messages, versions of the same major and timestamps", async () => {
		const a = await fingerprintOf(buildDiagnosticEvent(context, base));
		const b = await fingerprintOf(
			buildDiagnosticEvent(
				{ ...context, appVersion: "desktop-1.9.0", now: 5 },
				{ ...base, error: raw("two") },
			),
		);
		expect(a).toBe(b);
		expect(a).toMatch(/^[0-9a-f]{24}$/);
	});
	it("differs by class, surface and major version", async () => {
		const a = await fingerprintOf(buildDiagnosticEvent(context, base));
		const typeError = raw("x");
		typeError.name = "TypeError";
		expect(
			await fingerprintOf(
				buildDiagnosticEvent(context, { ...base, error: typeError }),
			),
		).not.toBe(a);
		expect(
			await fingerprintOf(
				buildDiagnosticEvent({ ...context, surface: "desktop-runner" }, base),
			),
		).not.toBe(a);
		expect(
			await fingerprintOf(
				buildDiagnosticEvent({ ...context, appVersion: "desktop-2.0.0" }, base),
			),
		).not.toBe(a);
	});
	it("reads the major version", () => {
		expect(majorVersion("desktop-12.3.4")).toBe("12");
		expect(majorVersion("a1b2c3d")).toBe("0");
	});
});

describe("a project folder check", () => {
	const input = { type: "runner-failed", errorClass: "FolderRefusedError" };
	const build = (folder: unknown) =>
		buildDiagnosticEvent(context, { ...input, folder } as never);

	it("keeps the codes, the looks, opened-before and the time", () => {
		const folder = {
			outcome: "stopped",
			probe: "EPERM",
			look: "EPERM",
			retry: "EPERM",
			openedBefore: true,
			ms: 212,
		};
		const event = build(folder);
		expect(event.folder).toEqual(folder);
		expect(parseDiagnosticEvent(event).ok).toBe(true);
	});

	it("lets no path or free text in", () => {
		for (const secret of SECRETS) {
			const event = build({
				outcome: "denied",
				probe: secret,
				openedBefore: false,
				ms: 1,
				path: secret,
			});
			expect(JSON.stringify(event)).not.toContain(secret);
			expect(event.errorClass).toBe("FolderRefusedError");
		}
	});
});
