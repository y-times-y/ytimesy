import {
	DIAGNOSTIC_BATCH_MAX_BYTES,
	DIAGNOSTIC_SURFACES,
	type DiagnosticEvent,
	diagnosticBatch,
	parseDiagnosticEvent,
	SERVER_INSTALL_ID,
} from "../../domain/diagnostics-event";
import { alertHour, type OwnerAlert } from "../../domain/owner-alerts";
import { renderIssuePage, renderIssuesPage } from "./diagnostics-admin";
import {
	consumeLimit,
	type DiagnosticsBucket,
	type DiagnosticsDb,
	dayKey,
	diagnosticsTotals,
	LIMIT_WINDOW_MS,
	listIssues,
	pruneDiagnostics,
	readIssue,
	recordDiagnosticEvent,
	recordMinidump,
} from "./diagnostics-store";
import {
	issueDiagnosticsToken,
	verifyDiagnosticsToken,
} from "./diagnostics-token";
import {
	originalPosition,
	type SourceMap,
	sourceMapKey,
} from "./source-map-lookup";

export const DIAGNOSTICS_PATH = "/api/diagnostics";
/** A minidump (Electron gzips it) is a few hundred KB; this is generous. */
export const MINIDUMP_MAX_BYTES = 2_500_000;

export const DIAGNOSTICS_LIMITS = {
	/** Events one install may send per hour. */
	installEventsPerHour: 60,
	/** Requests (batches) one install may make per hour. */
	installRequestsPerHour: 40,
	/** Events the whole fleet may send per hour (about 480,000 a day). */
	globalEventsPerHour: 20_000,
	/** Minidumps one install may upload per hour, and the fleet. */
	installDumpsPerHour: 6,
	globalDumpsPerHour: 500,
	/** Tokens one install id, and one network, may ask for per hour. */
	installTokensPerHour: 6,
	networkTokensPerHour: 30,
	globalTokensPerHour: 3_000,
};

export type DiagnosticsDeps = {
	readonly db?: DiagnosticsDb | undefined;
	readonly bucket?: DiagnosticsBucket | undefined;
	/** HMAC secret for install tokens; without it nothing is accepted. */
	readonly secret?: string | undefined;
	readonly now?: () => number;
	/** True when the account's spend guard has tripped: ingest pauses. */
	readonly spendGuardTripped?: () => Promise<boolean>;
	/** Owner-only gate for the admin pages. */
	readonly isOwner?: (request: Request) => Promise<boolean>;
	readonly alert?: (alert: OwnerAlert) => Promise<unknown>;
	readonly waitUntil?: (work: Promise<unknown>) => void;
	readonly appUrl?: string | undefined;
	/** Events of one fingerprint in an hour that count as a spike. */
	readonly spikePerHour?: number;
	readonly limits?: Partial<typeof DIAGNOSTICS_LIMITS>;
	/** 1 in this many requests prunes old counters (0 never; tests use 1). */
	readonly pruneEvery?: number;
};

const CLIENT_SURFACES = new Set<string>(
	DIAGNOSTIC_SURFACES.filter((surface) => surface !== "web-worker" && surface !== "edge"),
);
const INSTALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const json = (status: number, body: unknown, headers: HeadersInit = {}) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
	});
const refuse = (status: number, error: string, headers?: HeadersInit) =>
	json(status, { error }, headers);

async function readBounded(request: Request, limit: number) {
	const declared = request.headers.get("content-length");
	if (declared !== null && Number(declared) > limit) return null;
	const reader = request.body?.getReader();
	if (!reader) return new Uint8Array();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > limit) {
			await reader.cancel().catch(() => {});
			return null;
		}
		chunks.push(value);
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

async function networkKey(request: Request) {
	const address = request.headers.get("cf-connecting-ip") ?? "unknown";
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(address));
	return [...new Uint8Array(digest)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Answers /api/diagnostics/* requests; null for any other path. */
export async function handleDiagnosticsRequest(
	request: Request,
	deps: DiagnosticsDeps,
): Promise<Response | null> {
	const url = new URL(request.url);
	if (url.pathname !== DIAGNOSTICS_PATH && !url.pathname.startsWith(`${DIAGNOSTICS_PATH}/`))
		return null;
	const route = url.pathname.slice(DIAGNOSTICS_PATH.length);
	const now = (deps.now ?? Date.now)();
	const limits = { ...DIAGNOSTICS_LIMITS, ...deps.limits };

	if (route === "/admin" || route.startsWith("/admin/")) {
		if (request.method !== "GET") return refuse(405, "method");
		// Hidden from everyone else: the same 404 the app gives an unknown path.
		if (!deps.db || !deps.isOwner || !(await deps.isOwner(request).catch(() => false)))
			return new Response("Not found", { status: 404 });
		return adminPage(route, deps, deps.db, now);
	}

	if (request.method !== "POST") return refuse(405, "method");
	const db = deps.db;
	if (!db || !deps.secret) return refuse(503, "not-configured");

	if (route === "/token") return issueToken(request, deps.secret, db, limits, now);
	if (route !== "/ingest" && route !== "/minidump") return refuse(404, "not-found");

	// Both uploads: an install id and a token the Worker issued.
	const installId = (route === "/minidump" ? url.searchParams.get("install") : request.headers.get("x-ytimesy-install")) ?? "";
	const token = (route === "/minidump" ? url.searchParams.get("token") : request.headers.get("authorization")?.replace(/^Bearer /, "")) ?? "";
	if (!INSTALL_ID.test(installId) || !(await verifyDiagnosticsToken(deps.secret, installId, token, now)))
		return refuse(401, "unauthorized");
	if (deps.spendGuardTripped && (await deps.spendGuardTripped().catch(() => false)))
		return refuse(503, "paused", { "retry-after": "3600" });
	if (deps.pruneEvery && Math.floor(Math.random() * deps.pruneEvery) === 0)
		deps.waitUntil?.(pruneDiagnostics(db, now).catch(() => {}));

	return route === "/ingest"
		? ingest(request, deps, db, installId, limits, now)
		: minidump(request, url, deps, db, installId, limits, now);
}

async function issueToken(
	request: Request,
	secret: string,
	db: DiagnosticsDb,
	limits: typeof DIAGNOSTICS_LIMITS,
	now: number,
) {
	let installId = "";
	try {
		const body = (await request.json()) as { installId?: unknown };
		installId = typeof body.installId === "string" ? body.installId : "";
	} catch {
		return refuse(400, "invalid");
	}
	if (!INSTALL_ID.test(installId) || installId === SERVER_INSTALL_ID) return refuse(400, "invalid");
	const window = { windowMs: LIMIT_WINDOW_MS, now };
	const fits =
		(await consumeLimit(db, `token:install:${installId}`, { ...window, limit: limits.installTokensPerHour })) &&
		(await consumeLimit(db, `token:net:${await networkKey(request)}`, { ...window, limit: limits.networkTokensPerHour })) &&
		(await consumeLimit(db, "token:global", { ...window, limit: limits.globalTokensPerHour }));
	if (!fits) return refuse(429, "rate-limited", { "retry-after": "3600" });
	return json(200, { token: await issueDiagnosticsToken(secret, installId, now) });
}

async function ingest(
	request: Request,
	deps: DiagnosticsDeps,
	db: DiagnosticsDb,
	installId: string,
	limits: typeof DIAGNOSTICS_LIMITS,
	now: number,
) {
	const bytes = await readBounded(request, DIAGNOSTIC_BATCH_MAX_BYTES);
	if (!bytes) return refuse(413, "too-large");
	let body: unknown;
	try {
		body = JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		return refuse(400, "invalid");
	}
	const batch = diagnosticBatch.safeParse(body);
	if (!batch.success) return refuse(400, "invalid");
	const events: DiagnosticEvent[] = [];
	for (const raw of batch.data.events) {
		const parsed = parseDiagnosticEvent(raw);
		if (!parsed.ok) return refuse(parsed.reason === "too-large" ? 413 : 400, parsed.reason);
		// A token speaks for its own install and for client surfaces only.
		if (parsed.event.installId !== installId || !CLIENT_SURFACES.has(parsed.event.surface))
			return refuse(400, "invalid");
		events.push(parsed.event);
	}
	const cost = events.length;
	const window = { windowMs: LIMIT_WINDOW_MS, now };
	const fits =
		(await consumeLimit(db, `ingest:requests:${installId}`, { ...window, limit: limits.installRequestsPerHour })) &&
		(await consumeLimit(db, `ingest:events:${installId}`, { ...window, limit: limits.installEventsPerHour, cost })) &&
		(await consumeLimit(db, "ingest:events:global", { ...window, limit: limits.globalEventsPerHour, cost }));
	if (!fits) return refuse(429, "rate-limited", { "retry-after": "3600" });
	for (const event of events) await store(deps, db, event, now);
	return json(202, { accepted: events.length });
}

/** Records an event and, for a new issue or a spike, emails the owner. */
export async function store(deps: DiagnosticsDeps, db: DiagnosticsDb, event: DiagnosticEvent, now: number) {
	const recorded = await recordDiagnosticEvent(db, event, now);
	const spike = deps.spikePerHour ?? 20;
	const alerts: OwnerAlert[] = [];
	const where = `${event.surface}, ${event.errorClass}, ${event.type}${event.reason ? ` (${event.reason})` : ""}`;
	const detail = `Version: ${event.appVersion}\nOS: ${event.os.family}${event.os.version ? ` ${event.os.version}` : ""} ${event.arch}\nTop frame: ${event.frames[0] ? `${event.frames[0].file}:${event.frames[0].fn ?? event.frames[0].line}` : "none"}\n${deps.appUrl ? `Issue: ${deps.appUrl.replace(/\/$/, "")}${DIAGNOSTICS_PATH}/admin/${recorded.fingerprint}\n` : ""}`;
	// At most 5 new-issue emails an hour, whatever arrives.
	if (recorded.isNew && recorded.newIssuesLastHour <= 5)
		alerts.push({
			kind: "diagnostics",
			key: `new:${recorded.fingerprint}`,
			subject: `New crash or error: ${where}`,
			text: `A fingerprint not seen before.\n\n${detail}`,
		});
	if (recorded.hourCount >= spike && recorded.hourCount - event.count < spike)
		alerts.push({
			kind: "diagnostics",
			key: `spike:${recorded.fingerprint}:${alertHour(new Date(now))}`,
			subject: `Spike: ${recorded.hourCount} events this hour: ${where}`,
			text: `${recorded.hourCount} events of one fingerprint this hour.\n\n${detail}`,
		});
	if (deps.alert)
		for (const alert of alerts) {
			const sent = deps.alert(alert).catch(() => {});
			if (deps.waitUntil) deps.waitUntil(sent);
			else await sent;
		}
	return recorded;
}

async function minidump(
	request: Request,
	url: URL,
	deps: DiagnosticsDeps,
	db: DiagnosticsDb,
	installId: string,
	limits: typeof DIAGNOSTICS_LIMITS,
	now: number,
) {
	if (!deps.bucket) return refuse(503, "not-configured");
	if (!(request.headers.get("content-type") ?? "").startsWith("multipart/form-data"))
		return refuse(415, "type");
	const version = url.searchParams.get("v") ?? "unknown";
	const surfaceParam = url.searchParams.get("surface") ?? "desktop-main";
	const surface = CLIENT_SURFACES.has(surfaceParam) ? surfaceParam : "desktop-main";
	if (!/^[0-9A-Za-z._+-]{1,40}$/.test(version)) return refuse(400, "invalid");
	const window = { windowMs: LIMIT_WINDOW_MS, now };
	const fits =
		(await consumeLimit(db, `dump:${installId}`, { ...window, limit: limits.installDumpsPerHour })) &&
		(await consumeLimit(db, "dump:global", { ...window, limit: limits.globalDumpsPerHour }));
	if (!fits) return refuse(429, "rate-limited", { "retry-after": "3600" });
	const bytes = await readBounded(request, MINIDUMP_MAX_BYTES);
	if (!bytes) return refuse(413, "too-large");
	const objectKey = `minidumps/${dayKey(now)}/${installId}-${crypto.randomUUID()}.multipart`;
	await deps.bucket.put(objectKey, bytes, {
		httpMetadata: { contentType: request.headers.get("content-type") ?? "multipart/form-data" },
		customMetadata: {
			version,
			surface,
			installId,
			contentEncoding: request.headers.get("content-encoding") ?? "",
		},
	});
	await recordMinidump(db, { objectKey, installId, version, surface, bytes: bytes.byteLength }, now);
	// A dump has no stack we can read here: it counts as one crash per surface and version.
	await store(
		deps,
		db,
		{
			v: 1,
			surface: surface as DiagnosticEvent["surface"],
			type: "crash",
			appVersion: version,
			os: { family: "other" },
			arch: "other",
			errorClass: "Error",
			frames: [],
			reason: "crashed",
			installId,
			timestamp: now,
			count: 1,
		},
		now,
	);
	return new Response("ok", { status: 200, headers: { "cache-control": "no-store" } });
}

async function adminPage(route: string, deps: DiagnosticsDeps, db: DiagnosticsDb, now: number) {
	const headers = {
		"content-type": "text/html; charset=utf-8",
		"cache-control": "no-store",
		"content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
		"x-robots-tag": "noindex",
	};
	const fingerprint = route.slice("/admin/".length);
	if (route === "/admin" || route === "/admin/") {
		const [issues, totals] = await Promise.all([listIssues(db), diagnosticsTotals(db, now)]);
		return new Response(renderIssuesPage(issues, totals, now), { headers });
	}
	if (!/^[0-9a-f]{24}$/.test(fingerprint)) return new Response("Not found", { status: 404 });
	const found = await readIssue(db, fingerprint);
	if (!found) return new Response("Not found", { status: 404 });
	const mapped = deps.bucket ? await mapFrames(deps.bucket, found.issue.sample) : [];
	return new Response(renderIssuePage(found.issue, found.daily, mapped), { headers });
}

/** Frames of the issue's last event with their original source position, where a source map was uploaded. */
async function mapFrames(bucket: DiagnosticsBucket, sample: string) {
	try {
		const event = JSON.parse(sample) as DiagnosticEvent;
		const out: { frame: string; original: string | null }[] = [];
		for (const frame of event.frames) {
			const label = `${frame.file}:${frame.line ?? 0}:${frame.col ?? 0}${frame.fn ? ` ${frame.fn}` : ""}`;
			let original: string | null = null;
			if (frame.line) {
				const object = await bucket.get(sourceMapKey(event.appVersion, frame.file));
				if (object) {
					const position = originalPosition((await object.json()) as SourceMap, frame.line, frame.col ?? 1);
					if (position) original = `${position.source}:${position.line}:${position.column}`;
				}
			}
			out.push({ frame: label, original });
		}
		return out;
	} catch {
		return [];
	}
}
