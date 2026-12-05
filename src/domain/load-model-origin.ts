import { isLoadUserId } from "./test-account";

/**
 * A turn box may reach only each provider's official model origin
 * (turn-box-model-proxy.ts), so a box or a prompt-injected model cannot aim a
 * key at another host. Load tests run real turns against a fake model server
 * instead of a paid provider: that one origin, named by
 * YTIMESY_LOAD_MODEL_ORIGIN, is reachable for flagged load users
 * (ytimesy-load-NNN, made only by the internal capability-token action) and
 * for nobody else. The connection's own origin must equal it exactly.
 */
export function permittedLoadModelOrigin(
	userId: string,
	baseUrl: string,
	setting: string | undefined,
): string | undefined {
	if (!isLoadUserId(userId) || !setting?.trim()) return undefined;
	try {
		const configured = new URL(setting.trim());
		const actual = new URL(baseUrl);
		for (const url of [configured, actual])
			if (url.protocol !== "https:" || url.username || url.password)
				return undefined;
		return actual.origin === configured.origin ? actual.origin : undefined;
	} catch {
		return undefined;
	}
}
