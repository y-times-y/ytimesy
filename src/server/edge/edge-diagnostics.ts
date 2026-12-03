import { env } from "cloudflare:workers";
import { alertOwner } from "../adapters/owner-alerts";
import type { DiagnosticsDb } from "../diagnostics/diagnostics-store";
import { registerServerDiagnostics } from "../diagnostics/server-report";

/**
 * The edge executor reports its own unhandled exceptions and failed turns to
 * the same D1 table as the web Worker (error class, route, build id only).
 * A side-effect import: the binding is read once per isolate, so Durable
 * Objects and the scheduled tick share it. No binding, no reports.
 */
const bindings = env as unknown as { DIAGNOSTICS_DB?: DiagnosticsDb };
if (bindings.DIAGNOSTICS_DB)
	registerServerDiagnostics({
		db: bindings.DIAGNOSTICS_DB,
		surface: "edge",
		appUrl: process.env.APP_URL,
		alert: (alert) => alertOwner(alert),
		spikePerHour: Number(process.env.DIAGNOSTICS_SPIKE_PER_HOUR) || 20,
	});
