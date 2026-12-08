import {
	buildDiagnosticEvent,
	type DiagnosticEventType,
	SERVER_INSTALL_ID,
} from "../../domain/diagnostics-event";
import { BUILD_ID } from "../../lib/build-id";
import { type DiagnosticsDeps, store } from "./diagnostics-routes";
import { consumeLimit, LIMIT_WINDOW_MS } from "./diagnostics-store";

/**
 * The Workers report their own unhandled exceptions and failed turns here:
 * error class, route name, build id. Never the message, never a user's data,
 * so no consent step; the same scrubber and allowlist as every other surface.
 */
type Registration = DiagnosticsDeps & { readonly surface: "web-worker" | "edge" };
let registered: Registration | null = null;

/** Server events an hour, all together: a crash loop must not fill the database. */
export const SERVER_EVENTS_PER_HOUR = 2_000;

/** Called once per Worker with its bindings (server.ts; the edge executor). */
export function registerServerDiagnostics(registration: Registration | null) {
	registered = registration;
}

export function serverDiagnosticsRegistered() {
	return registered !== null;
}

/** Best effort and never throws: a diagnostics problem must not add a second failure. */
export async function reportServerDiagnostic(
	error: unknown,
	where: {
		readonly route?: string | undefined;
		readonly type?: DiagnosticEventType;
		readonly errorClass?: string;
	} = {},
): Promise<void> {
	const target = registered;
	// Server events need no token: nothing here comes from a client.
	if (!target?.db) return;
	const work = send(target, error, where);
	// Fire-and-forget callers: the Worker keeps the isolate alive until it settles.
	target.waitUntil?.(work);
	await work;
}

async function send(
	target: Registration,
	error: unknown,
	where: {
		readonly route?: string | undefined;
		readonly type?: DiagnosticEventType;
		readonly errorClass?: string;
	},
) {
	if (!target.db) return;
	try {
		const now = (target.now ?? Date.now)();
		const event = buildDiagnosticEvent(
			{
				surface: target.surface,
				appVersion: BUILD_ID,
				installId: SERVER_INSTALL_ID,
				now,
			},
			{
				type: where.type ?? "error",
				error,
				...(where.route ? { route: where.route } : {}),
				...(where.errorClass ? { errorClass: where.errorClass } : {}),
			},
		);
		const fits = await consumeLimit(target.db, "server:events", {
			windowMs: LIMIT_WINDOW_MS,
			limit: SERVER_EVENTS_PER_HOUR,
			now,
		});
		if (!fits) return;
		await store(target, target.db, event, now);
	} catch {
		// Swallowed on purpose.
	}
}
