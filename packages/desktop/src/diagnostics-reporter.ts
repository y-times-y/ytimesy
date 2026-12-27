/**
 * Crash and error diagnostics for the desktop app (docs/diagnostics.md).
 *
 * Every event is built by the shared scrubber (src/domain/diagnostics-event.ts)
 * before it is stored or sent: error class, our own top frames, versions,
 * counts. Never a message, path, URL or chat content.
 *
 * - A local ring buffer of the last events is ALWAYS written, whatever the
 *   person chose, and never leaves the computer by itself (Help > Diagnostics).
 * - Sending needs the person's "Share anonymous usage stats" choice to be on.
 *   With it off nothing is queued and no network call is made. Turning it off
 *   later discards what was queued.
 * - A bounded queue on disk holds events until they can be posted.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
	buildDiagnosticEvent,
	DIAGNOSTIC_BATCH_MAX_EVENTS,
	type DiagnosticEvent,
	type DiagnosticInput,
	type DiagnosticSurface,
} from "../../../src/domain/diagnostics-event.ts";

export const RING_SIZE = 100;
export const QUEUE_SIZE = 50;
const FLUSH_DELAY_MS = 5_000;

export type ReporterInput = {
	/** The app's data folder (userData). */
	readonly dir: string;
	readonly appVersion: string;
	readonly platform: string;
	readonly osRelease: string;
	readonly arch: string;
	/** The app's origin; events go to <origin>/api/diagnostics/*. */
	readonly origin: string;
	/** Whether the person's choice allows sending right now. */
	readonly consent: () => boolean;
	readonly fetch?: typeof fetch;
	readonly now?: () => number;
	readonly randomUUID?: () => string;
	/** Tests flush by hand. */
	readonly autoFlush?: boolean;
};

function readJson<T>(file: string, fallback: T): T {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8")) as T;
	} catch {
		return fallback;
	}
}

function writeJson(file: string, value: unknown) {
	try {
		const temp = `${file}.tmp`;
		fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
		fs.renameSync(temp, file);
	} catch {
		// A read-only data folder: the events last until the app quits.
	}
}

const month = (ms: number) => new Date(ms).toISOString().slice(0, 7);

export function createDiagnosticsReporter(input: ReporterInput) {
	const files = {
		install: path.join(input.dir, "diagnostics-install.json"),
		ring: path.join(input.dir, "diagnostics-log.json"),
		queue: path.join(input.dir, "diagnostics-queue.json"),
		token: path.join(input.dir, "diagnostics-token.json"),
	};
	const now = input.now ?? Date.now;
	const send = input.fetch ?? globalThis.fetch;
	let ring: DiagnosticEvent[] = readJson<DiagnosticEvent[]>(files.ring, []);
	let queue: DiagnosticEvent[] = readJson<DiagnosticEvent[]>(files.queue, []);
	let timer: NodeJS.Timeout | undefined;
	let flushing: Promise<void> | null = null;

	/** A random id for this install: not the account, not the computer's name. */
	function installId() {
		const saved = readJson<{ installId?: string }>(files.install, {});
		if (
			typeof saved.installId === "string" &&
			/^[0-9a-f-]{36}$/.test(saved.installId)
		)
			return saved.installId;
		const fresh = (input.randomUUID ?? crypto.randomUUID)();
		writeJson(files.install, { installId: fresh });
		return fresh;
	}
	const id = installId();

	const endpoint = (suffix: string) =>
		`${input.origin.replace(/\/$/, "")}/api/diagnostics/${suffix}`;

	/** The token for this month (cached on disk), or null when the server will not give one. */
	async function token(force = false): Promise<string | null> {
		const saved = readJson<{ token?: string; month?: string }>(files.token, {});
		if (!force && saved.token && saved.month === month(now()))
			return saved.token;
		try {
			const response = await send(endpoint("token"), {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ installId: id }),
				signal: AbortSignal.timeout(10_000),
			});
			if (!response.ok) return null;
			const body = (await response.json()) as { token?: unknown };
			if (typeof body.token !== "string") return null;
			writeJson(files.token, { token: body.token, month: month(now()) });
			return body.token;
		} catch {
			return null;
		}
	}

	async function post(events: DiagnosticEvent[], bearer: string) {
		return send(endpoint("ingest"), {
			method: "POST",
			headers: {
				"content-type": "application/json",
				authorization: `Bearer ${bearer}`,
				"x-ytimesy-install": id,
			},
			body: JSON.stringify({ events }),
			signal: AbortSignal.timeout(10_000),
		});
	}

	async function flushNow() {
		if (!input.consent()) {
			// The choice is off: nothing waits to be sent.
			if (queue.length > 0) {
				queue = [];
				writeJson(files.queue, queue);
			}
			return;
		}
		while (queue.length > 0) {
			let bearer = await token();
			if (!bearer) return;
			const batch = queue.slice(0, DIAGNOSTIC_BATCH_MAX_EVENTS);
			let response: Response;
			try {
				response = await post(batch, bearer);
				if (response.status === 401) {
					bearer = await token(true);
					if (!bearer) return;
					response = await post(batch, bearer);
				}
			} catch {
				return;
			}
			if (response.status === 400 || response.status === 413) {
				// The server will never accept these: drop them rather than loop.
				queue = queue.slice(batch.length);
				writeJson(files.queue, queue);
				continue;
			}
			if (response.status !== 202) return;
			queue = queue.slice(batch.length);
			writeJson(files.queue, queue);
			if (!input.consent()) {
				queue = [];
				writeJson(files.queue, queue);
				return;
			}
		}
	}

	/** Sends what is queued, if the choice allows it. One flush at a time. */
	function flush(): Promise<void> {
		flushing ??= flushNow().finally(() => {
			flushing = null;
		});
		return flushing;
	}

	/**
	 * Records an event: always in the local log; queued and sent only when the
	 * choice allows it. Never throws.
	 */
	function record(
		surface: DiagnosticSurface,
		event: DiagnosticInput,
	): DiagnosticEvent | null {
		try {
			const built = buildDiagnosticEvent(
				{
					surface,
					appVersion: input.appVersion,
					platform: input.platform,
					osVersion: input.osRelease,
					arch: input.arch,
					installId: id,
					now: now(),
				},
				event,
			);
			ring = [...ring, built].slice(-RING_SIZE);
			writeJson(files.ring, ring);
			if (input.consent()) {
				queue = [...queue, built].slice(-QUEUE_SIZE);
				writeJson(files.queue, queue);
				if (input.autoFlush !== false && !timer) {
					timer = setTimeout(() => {
						timer = undefined;
						void flush();
					}, FLUSH_DELAY_MS);
					timer.unref?.();
				}
			}
			return built;
		} catch {
			return null;
		}
	}

	return {
		installId: () => id,
		record,
		flush,
		/** Token for the crash reporter's upload URL (cached; fetched only when asked). */
		token,
		cachedToken: () => {
			const saved = readJson<{ token?: string; month?: string }>(
				files.token,
				{},
			);
			return saved.token && saved.month === month(now()) ? saved.token : null;
		},
		log: () => [...ring],
		queued: () => queue.length,
		/** The local log as text for Help > Diagnostics. */
		logText: () =>
			`${JSON.stringify(
				{
					note: "ytimesy diagnostics log: error classes, our own code frames, versions and counts. No chat content, paths or URLs.",
					installId: id,
					events: ring,
				},
				null,
				2,
			)}\n`,
	};
}

export type DiagnosticsReporter = ReturnType<typeof createDiagnosticsReporter>;

/** The usage choice the app page stores (src/features/analytics/replay-choice.ts REPLAY_CHOICE_KEY). */
export const CHOICE_STORAGE_KEY = "ytimesy.replay-consent";

/** Reporting is on only for an explicit "allowed"; no choice yet counts as off. */
export function choiceAllowsReports(value: unknown) {
	return value === "allowed";
}

/**
 * Whether native crash dumps may be uploaded: only with an explicit yes and a
 * token. With no choice yet (the first run) or a no, dumps stay on this
 * computer and nothing is sent.
 */
export function crashUploadAllowed(sharing: boolean, token: string | null) {
	return sharing && token !== null;
}

/** The saved last-seen choice (main cannot read the page's storage at start-up). */
export function readSavedChoice(dir: string) {
	return (
		readJson<{ allowed?: boolean }>(
			path.join(dir, "diagnostics-consent.json"),
			{},
		).allowed === true
	);
}
/** Whether a choice was ever seen on this computer (false on the first run). */
export function hasSavedChoice(dir: string) {
	return fs.existsSync(path.join(dir, "diagnostics-consent.json"));
}
export function saveChoice(dir: string, allowed: boolean) {
	writeJson(path.join(dir, "diagnostics-consent.json"), { allowed });
}

/** "stopped (probe EPERM, look EPERM), opened before, 212 ms": codes only. */
function folderWords(folder: NonNullable<DiagnosticEvent["folder"]>) {
	const looks = (["probe", "look", "retry", "git"] as const)
		.filter((route) => folder[route])
		.map((route) => `${route} ${folder[route]}`)
		.join(", ");
	return `${folder.outcome} (${looks})${folder.openedBefore ? ", opened before" : ""}, ${folder.ms} ms`;
}

/** A scrubbed summary of recent events for the Help > Diagnostics dialog. */
export function logSummary(events: readonly DiagnosticEvent[], limit = 8) {
	if (events.length === 0) return "No problems recorded on this computer.";
	return events
		.slice(-limit)
		.reverse()
		.map(
			(event) =>
				`${new Date(event.timestamp).toISOString().slice(0, 16).replace("T", " ")}  ${event.surface}  ${event.type}  ${event.errorClass}${event.reason ? `  ${event.reason}` : ""}${event.folder ? `  ${folderWords(event.folder)}` : ""}`,
		)
		.join("\n");
}
