/**
 * The ingest Worker's routes against a real local D1 and R2 (miniflare, via
 * wrangler's platform proxy): the allowlist, size caps, auth, rate limits, the
 * spend guard, the minidump store, alerts and the owner-only admin pages.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildDiagnosticEvent } from "../../domain/diagnostics-event";
import type { OwnerAlert } from "../../domain/owner-alerts";
import {
	type DiagnosticsDeps,
	handleDiagnosticsRequest,
	MINIDUMP_MAX_BYTES,
} from "./diagnostics-routes";
import type { DiagnosticsBucket, DiagnosticsDb } from "./diagnostics-store";
import { issueDiagnosticsToken } from "./diagnostics-token";

const SECRET = "test-secret";
const INSTALL = "5c1f0d6e-2b8a-4c77-9a0e-1d2f3a4b5c6d";
const NOW = Date.parse("2026-12-02T10:00:00Z");
const ORIGIN = "https://app.test";

let proxy: Awaited<ReturnType<typeof getPlatformProxy>>;
let db: DiagnosticsDb;
let bucket: Omit<DiagnosticsBucket, "get"> & {
	list(): Promise<{ objects: { key: string }[] }>;
	get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer>; json(): Promise<unknown>; customMetadata?: Record<string, string> } | null>;
};

beforeAll(async () => {
	const dir = mkdtempSync(join(tmpdir(), "diagnostics-test-"));
	const config = join(dir, "wrangler.jsonc");
	writeFileSync(
		config,
		JSON.stringify({
			name: "diagnostics-test",
			compatibility_date: "2026-10-08",
			d1_databases: [{ binding: "DIAGNOSTICS_DB", database_name: "diagnostics", database_id: "00000000-0000-0000-0000-000000000001" }],
			r2_buckets: [{ binding: "DIAGNOSTICS_BUCKET", bucket_name: "diagnostics" }],
		}),
	);
	proxy = await getPlatformProxy({ configPath: config, persist: false });
	db = (proxy.env as Record<string, unknown>).DIAGNOSTICS_DB as DiagnosticsDb;
	bucket = (proxy.env as Record<string, unknown>).DIAGNOSTICS_BUCKET as typeof bucket;
	const sql = readFileSync(
		new URL("../../../d1/diagnostics/migrations/0001_diagnostics.sql", import.meta.url),
		"utf8",
	)
		.split("\n")
		.filter((line) => !line.trim().startsWith("--"))
		.join("\n");
	for (const statement of sql.split(";").map((part) => part.trim()).filter(Boolean))
		await db.prepare(statement).run();
}, 60_000);

afterAll(async () => {
	await proxy?.dispose();
});

const alerts: OwnerAlert[] = [];
function deps(extra: Partial<DiagnosticsDeps> = {}): DiagnosticsDeps {
	return {
		db,
		bucket,
		secret: SECRET,
		now: () => NOW,
		alert: async (alert) => void alerts.push(alert),
		appUrl: ORIGIN,
		isOwner: async (request) => request.headers.get("x-owner") === "yes",
		...extra,
	};
}

const event = (extra: Record<string, unknown> = {}) => ({
	...buildDiagnosticEvent(
		{ surface: "desktop-main", appVersion: "desktop-1.0.0", platform: "darwin", osVersion: "25.5.0", arch: "arm64", installId: INSTALL, now: NOW },
		{ type: "error", stack: "Error: x\n    at runTurn (app.asar/dist/main.cjs:10:5)" },
	),
	...extra,
});

async function ingest(body: unknown, options: { install?: string; token?: string | null; deps?: DiagnosticsDeps } = {}) {
	const install = options.install ?? INSTALL;
	const token = options.token === undefined ? await issueDiagnosticsToken(SECRET, install, NOW) : options.token;
	const request = new Request(`${ORIGIN}/api/diagnostics/ingest`, {
		method: "POST",
		headers: {
			"x-ytimesy-install": install,
			...(token ? { authorization: `Bearer ${token}` } : {}),
		},
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
	return (await handleDiagnosticsRequest(request, options.deps ?? deps())) as Response;
}

describe("token", () => {
	it("issues a token that the ingest accepts", async () => {
		const response = (await handleDiagnosticsRequest(
			new Request(`${ORIGIN}/api/diagnostics/token`, { method: "POST", body: JSON.stringify({ installId: INSTALL }) }),
			deps(),
		)) as Response;
		expect(response.status).toBe(200);
		const { token } = (await response.json()) as { token: string };
		expect((await ingest({ events: [event()] }, { token })).status).toBe(202);
	});
	it("refuses a bad install id and rate-limits issuing", async () => {
		const ask = (installId: string, limits = {}) =>
			handleDiagnosticsRequest(
				new Request(`${ORIGIN}/api/diagnostics/token`, { method: "POST", body: JSON.stringify({ installId }) }),
				deps({ limits }),
			) as Promise<Response>;
		expect((await ask("../etc")).status).toBe(400);
		const other = "11111111-2222-4333-8444-555555555555";
		expect((await ask(other, { installTokensPerHour: 2 })).status).toBe(200);
		expect((await ask(other, { installTokensPerHour: 2 })).status).toBe(200);
		expect((await ask(other, { installTokensPerHour: 2 })).status).toBe(429);
	});
});

describe("ingest", () => {
	it("stores an event as an issue and counts it", async () => {
		const response = await ingest({ events: [event(), event()] });
		expect(response.status).toBe(202);
		const row = await db.prepare("select count, surface, last_version from issues").first<{ count: number; surface: string; last_version: string }>();
		expect(row).toMatchObject({ count: 3, surface: "desktop-main", last_version: "desktop-1.0.0" });
		const install = await db.prepare("select install_id from installs").first<{ install_id: string }>();
		expect(install?.install_id).toBe(INSTALL);
	});

	it("emails the owner once for a new fingerprint", async () => {
		const fresh = event({ errorClass: "RangeError" });
		await ingest({ events: [fresh] });
		await ingest({ events: [fresh] });
		const news = alerts.filter((alert) => alert.kind === "diagnostics" && alert.key.startsWith("new:"));
		expect(news.length).toBeGreaterThanOrEqual(1);
		expect(news.at(-1)?.text).toContain("/api/diagnostics/admin/");
		expect(JSON.stringify(news)).not.toContain(INSTALL);
	});

	it("alerts on a spike once", async () => {
		const spiky = event({ errorClass: "SpikeError" });
		const before = alerts.length;
		await ingest({ events: [spiky] }, { deps: deps({ spikePerHour: 3 }) });
		await ingest({ events: [spiky] }, { deps: deps({ spikePerHour: 3 }) });
		await ingest({ events: [spiky] }, { deps: deps({ spikePerHour: 3 }) });
		await ingest({ events: [spiky] }, { deps: deps({ spikePerHour: 3 }) });
		expect(alerts.slice(before).filter((alert) => alert.key.startsWith("spike:"))).toHaveLength(1);
	});

	it("rejects unknown fields, other installs' events and server surfaces", async () => {
		expect((await ingest({ events: [event({ message: "chat text" })] })).status).toBe(400);
		expect((await ingest({ events: [event({ installId: "11111111-2222-4333-8444-555555555555" })] })).status).toBe(400);
		expect((await ingest({ events: [event({ surface: "edge" })] })).status).toBe(400);
		expect((await ingest({ events: [], extra: 1 })).status).toBe(400);
		expect((await ingest("not json")).status).toBe(400);
	});

	it("rejects an event over 8 KB and a body over the cap", async () => {
		expect((await ingest({ events: [event({ junk: "x".repeat(9000) })] })).status).toBe(413);
		expect((await ingest("x".repeat(50_000))).status).toBe(413);
	});

	it("rejects a missing, wrong or other install's token", async () => {
		expect((await ingest({ events: [event()] }, { token: null })).status).toBe(401);
		expect((await ingest({ events: [event()] }, { token: "2026-12.deadbeef" })).status).toBe(401);
		const mine = await issueDiagnosticsToken(SECRET, INSTALL, NOW);
		expect((await ingest({ events: [event({ installId: "11111111-2222-4333-8444-555555555555" })] }, { install: "11111111-2222-4333-8444-555555555555", token: mine })).status).toBe(401);
		// Rotated: a token from two months ago is stale, last month's still works.
		expect((await ingest({ events: [event()] }, { token: await issueDiagnosticsToken(SECRET, INSTALL, NOW - 70 * 86_400_000) })).status).toBe(401);
		expect((await ingest({ events: [event()] }, { token: await issueDiagnosticsToken(SECRET, INSTALL, NOW - 20 * 86_400_000) })).status).toBe(202);
	});

	it("limits per install and for the whole fleet", async () => {
		const tight = deps({ limits: { installEventsPerHour: 3 } });
		const install = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
		const body = { events: [event({ installId: install }), event({ installId: install })] };
		expect((await ingest(body, { install, deps: tight })).status).toBe(202);
		const limited = await ingest(body, { install, deps: tight });
		expect(limited.status).toBe(429);
		expect(limited.headers.get("retry-after")).toBeTruthy();
		const other = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee";
		expect((await ingest({ events: [event({ installId: other })] }, { install: other, deps: deps({ limits: { globalEventsPerHour: 1 } }) })).status).toBe(429);
	});

	it("pauses while the spend guard is tripped", async () => {
		const response = await ingest({ events: [event()] }, { deps: deps({ spendGuardTripped: async () => true }) });
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: "paused" });
	});

	it("is not configured without a secret or database", async () => {
		expect((await ingest({ events: [event()] }, { deps: deps({ secret: undefined }) })).status).toBe(503);
		expect((await ingest({ events: [event()] }, { deps: deps({ db: undefined }) })).status).toBe(503);
	});

	it("ignores other paths and methods", async () => {
		expect(await handleDiagnosticsRequest(new Request(`${ORIGIN}/projects`), deps())).toBeNull();
		expect(((await handleDiagnosticsRequest(new Request(`${ORIGIN}/api/diagnostics/ingest`), deps())) as Response).status).toBe(405);
	});
});

describe("minidump", () => {
	const dump = async (extra: { body?: Uint8Array; type?: string; install?: string; query?: string; deps?: DiagnosticsDeps } = {}) => {
		const install = extra.install ?? INSTALL;
		const token = await issueDiagnosticsToken(SECRET, install, NOW);
		const boundary = "----electron";
		const body = extra.body ?? new TextEncoder().encode(`--${boundary}\r\ncontent-disposition: form-data; name="upload_file_minidump"; filename="x.dmp"\r\n\r\nMDMP-bytes\r\n--${boundary}--\r\n`);
		return (await handleDiagnosticsRequest(
			new Request(`${ORIGIN}/api/diagnostics/minidump?install=${install}&token=${token}&v=desktop-1.0.0${extra.query ?? ""}`, {
				method: "POST",
				headers: { "content-type": extra.type ?? `multipart/form-data; boundary=${boundary}` },
				body: (extra.body ?? body) as BodyInit,
			}),
			extra.deps ?? deps(),
		)) as Response;
	};

	it("stores the upload in R2, records it and counts a crash", async () => {
		const response = await dump({ query: "&surface=desktop-renderer" });
		expect(response.status).toBe(200);
		const listed = await bucket.list();
		const key = listed.objects.map((o) => o.key).find((k) => k.startsWith("minidumps/2026-12-02/"));
		expect(key).toContain(INSTALL);
		const stored = await bucket.get(key as string);
		expect(new TextDecoder().decode(await stored?.arrayBuffer())).toContain("MDMP-bytes");
		const row = await db.prepare("select version, surface, bytes from minidumps").first<{ version: string; surface: string; bytes: number }>();
		expect(row).toMatchObject({ version: "desktop-1.0.0", surface: "desktop-renderer" });
		const issue = await db.prepare("select type, surface from issues where type = 'crash'").first<{ type: string; surface: string }>();
		expect(issue).toMatchObject({ type: "crash", surface: "desktop-renderer" });
	});

	it("refuses a non-multipart body, an oversized one, a bad token and a flood", async () => {
		expect((await dump({ type: "application/json" })).status).toBe(415);
		expect((await dump({ body: new Uint8Array(MINIDUMP_MAX_BYTES + 1) })).status).toBe(413);
		const bad = (await handleDiagnosticsRequest(
			new Request(`${ORIGIN}/api/diagnostics/minidump?install=${INSTALL}&token=2026-12.00&v=1`, { method: "POST", headers: { "content-type": "multipart/form-data; boundary=x" }, body: "x" }),
			deps(),
		)) as Response;
		expect(bad.status).toBe(401);
		const install = "cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee";
		const tight = deps({ limits: { installDumpsPerHour: 1 } });
		expect((await dump({ install, deps: tight })).status).toBe(200);
		expect((await dump({ install, deps: tight })).status).toBe(429);
	});
});

describe("admin pages", () => {
	const get = async (path: string, owner = true) =>
		(await handleDiagnosticsRequest(
			new Request(`${ORIGIN}/api/diagnostics/admin${path}`, { headers: owner ? { "x-owner": "yes" } : {} }),
			deps(),
		)) as Response;

	it("is a 404 for anyone but the owner", async () => {
		expect((await get("", false)).status).toBe(404);
		expect((await get("/aaaaaaaaaaaaaaaaaaaaaaaa", false)).status).toBe(404);
	});

	it("lists issues and opens one, escaped, with no script allowed", async () => {
		const list = await get("");
		expect(list.status).toBe(200);
		expect(list.headers.get("content-security-policy")).toContain("default-src 'none'");
		const html = await list.text();
		expect(html).toContain("RangeError");
		expect(html).toContain("dist/main.cjs:runTurn");
		const fingerprint = /admin\/([0-9a-f]{24})/.exec(html)?.[1] as string;
		const one = await get(`/${fingerprint}`);
		expect(one.status).toBe(200);
		expect(await one.text()).toContain(fingerprint);
		expect((await get("/not-a-fingerprint")).status).toBe(404);
	});

	it("applies an uploaded source map to the issue's frames", async () => {
		// One mapping: generated line 10 column 4 -> src/turn.ts line 42 column 3 (0-based 41 and 2).
		const map = { version: 3, sources: ["src/turn.ts"], mappings: `${";".repeat(9)}IAyCE` };
		await bucket.put("sourcemaps/desktop-1.0.0/dist/main.cjs.map", new TextEncoder().encode(JSON.stringify(map)));
		const html = await (await get("")).text();
		const fingerprint = /admin\/([0-9a-f]{24})/.exec(html)?.[1] as string;
		const page = await (await get(`/${fingerprint}`)).text();
		expect(page).toContain("src/turn.ts:42:3");
	});
});
