/**
 * Asks the server which desktop versions it still supports (/api/version,
 * docs/desktop-versioning.md). Fails open: a server that is down, slow or
 * answers nonsense gives null, and the app goes on as it was.
 */
import {
	type DesktopVersionPolicy,
	parseDesktopVersionPolicy,
} from "../../../src/domain/desktop-version.ts";

export const POLICY_TIMEOUT_MS = 8_000;

export async function fetchVersionPolicy(input: {
	readonly fetch: typeof fetch;
	/** The app's origin (https://ytimesy.com). */
	readonly origin: string;
	readonly timeoutMs?: number;
}): Promise<DesktopVersionPolicy | null> {
	try {
		const response = await input.fetch(
			`${input.origin.replace(/\/+$/, "")}/api/version`,
			{
				signal: AbortSignal.timeout(input.timeoutMs ?? POLICY_TIMEOUT_MS),
				headers: { accept: "application/json" },
			},
		);
		if (!response.ok) return null;
		return parseDesktopVersionPolicy(await response.json());
	} catch {
		return null;
	}
}
