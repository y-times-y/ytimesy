import { presignedR2Url, r2Configuration } from "../adapters/checkpoints/r2";
import type { TurnBoxBundle } from "./turn-box-routes";

/** The object scripts/publish-turn-box.ts writes last: which program is current. */
export const TURN_BOX_MANIFEST_KEY = "turn-box/latest.json";
/** The same for the workspace host agent (scripts/publish-workspace-host.ts). */
export const WORKSPACE_HOST_MANIFEST_KEY = "workspace-host/latest.json";
const LINK_SECONDS = 300;

type PublishedProgram = {
	readonly manifestKey: string;
	/** What the manifest's key must look like, so it never names another object. */
	readonly objectKey: RegExp;
};

/**
 * A published program to download: a five-minute link to the bundle the
 * manifest names in the private R2 bucket (the machine holds no R2 key) and
 * its checksum. Null while nothing is published or R2 is not configured.
 */
async function publishedBundleFromR2(
	program: PublishedProgram,
	now: Date,
): Promise<TurnBoxBundle | null> {
	const config = r2Configuration();
	if (!config) return null;
	const manifest = await fetch(
		presignedR2Url({
			config,
			method: "GET",
			key: program.manifestKey,
			expiresSeconds: 60,
			now,
		}),
		{ redirect: "manual", signal: AbortSignal.timeout(15_000) },
	);
	if (!manifest.ok) {
		await manifest.body?.cancel().catch(() => undefined);
		return null;
	}
	const parsed = (await manifest.json()) as {
		key?: unknown;
		sha256?: unknown;
		version?: unknown;
	};
	if (
		typeof parsed.key !== "string" ||
		!program.objectKey.test(parsed.key) ||
		typeof parsed.sha256 !== "string" ||
		!/^[a-f0-9]{64}$/.test(parsed.sha256) ||
		typeof parsed.version !== "string"
	)
		return null;
	return {
		url: presignedR2Url({
			config,
			method: "GET",
			key: parsed.key,
			expiresSeconds: LINK_SECONDS,
			now,
		}),
		sha256: parsed.sha256,
		version: parsed.version,
	};
}

/** The turn box program (GET /box/v1/bundle). */
export function turnBoxBundleFromR2(now = new Date()) {
	return publishedBundleFromR2(
		{
			manifestKey: TURN_BOX_MANIFEST_KEY,
			objectKey: /^turn-box\/[a-f0-9]{16,64}\.mjs\.gz$/,
		},
		now,
	);
}

/** The workspace host agent (GET /host/v1/bundle). */
export function workspaceHostBundleFromR2(now = new Date()) {
	return publishedBundleFromR2(
		{
			manifestKey: WORKSPACE_HOST_MANIFEST_KEY,
			objectKey: /^workspace-host\/[a-f0-9]{16,64}\.tar\.gz$/,
		},
		now,
	);
}
