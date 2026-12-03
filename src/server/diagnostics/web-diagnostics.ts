import { alertOwner } from "../adapters/owner-alerts";
import { fleetInfrastructureUsage } from "../adapters/infrastructure-usage";
import { isInfrastructureAdmin } from "../auth/infrastructure-admin";
import type { DiagnosticsDeps } from "./diagnostics-routes";
import type { DiagnosticsBucket, DiagnosticsDb } from "./diagnostics-store";

/**
 * The web Worker's wiring of the diagnostics routes: its D1 and R2 bindings,
 * the token secret, the account's spend guard, the owner gate and the owner
 * email.
 */
export type DiagnosticsBindings = {
	readonly DIAGNOSTICS_DB?: DiagnosticsDb;
	readonly DIAGNOSTICS_BUCKET?: DiagnosticsBucket;
};

const GUARD_CACHE_MS = 60_000;
let guard: { at: number; tripped: boolean } | null = null;

/**
 * True while the fleet's monthly or lifetime spend is at its cap: collecting
 * diagnostics pauses with everything else. Fails open (an unreadable guard
 * never silences crash reports) and is cached for a minute per isolate.
 */
export async function spendGuardTripped(
	read: typeof fleetInfrastructureUsage = fleetInfrastructureUsage,
	now = Date.now(),
) {
	if (guard && now - guard.at < GUARD_CACHE_MS) return guard.tripped;
	let tripped = false;
	try {
		const usage = await read();
		tripped = Boolean(
			usage &&
				((usage.monthlyCapMicroUsd > 0 &&
					usage.monthlyUsedMicroUsd >= usage.monthlyCapMicroUsd) ||
					(usage.lifetimeCapMicroUsd > 0 &&
						usage.lifetimeUsedMicroUsd >= usage.lifetimeCapMicroUsd)),
		);
	} catch {
		tripped = false;
	}
	guard = { at: now, tripped };
	return tripped;
}

/** Owner only: a signed-in user listed in YTIMESY_ADMIN_USER_IDS (auth/infrastructure-admin.ts). */
async function requestIsOwner(request: Request) {
	// Loaded here so the auth stack is not pulled into every diagnostics call.
	const { readSession } = await import("../auth/auth");
	const session = await readSession(request.headers);
	return Boolean(session && isInfrastructureAdmin(session.user.id));
}

export function webDiagnosticsDeps(
	env: DiagnosticsBindings,
	waitUntil: (work: Promise<unknown>) => void,
): DiagnosticsDeps {
	return {
		db: env.DIAGNOSTICS_DB,
		bucket: env.DIAGNOSTICS_BUCKET,
		secret: process.env.DIAGNOSTICS_TOKEN_SECRET,
		appUrl: process.env.APP_URL,
		spendGuardTripped: () => spendGuardTripped(),
		isOwner: requestIsOwner,
		alert: (alert) => alertOwner(alert),
		waitUntil,
		spikePerHour: Number(process.env.DIAGNOSTICS_SPIKE_PER_HOUR) || 20,
		pruneEvery: 200,
	};
}
