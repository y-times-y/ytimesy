import { createHash } from "node:crypto";
import {
	type AwsCredentials,
	signAwsRequest,
} from "../../../infra/workspace-host/scaler.mjs";

/**
 * Every release's hashed client files, in the release bucket. The publish
 * (scripts/publish-origin.ts) puts them there before any server hears of the
 * release, so a server that still runs the old build can answer a page the new
 * one just made: it does not have those files on disk yet.
 */

/** Under releases/, the one prefix the server's role may read and the deploy user may write. */
export const RELEASED_ASSETS_PREFIX = "releases/assets/";

/** A name the build makes (`styles-DOR_W2KP.css`): flat, with its hash. Anything else is never looked up. */
const BUILT_NAME = /^[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/;
const EMPTY_BODY = createHash("sha256").update("").digest("hex");
const TIMEOUT_MS = 5_000;

export function releasedAssetReader(options: {
	readonly bucket: string;
	readonly region: string;
	readonly credentials: () => Promise<AwsCredentials>;
	readonly fetcher?: typeof fetch;
	readonly now?: () => number;
}) {
	const { fetcher = fetch, now = Date.now } = options;
	const host = `${options.bucket}.s3.${options.region}.amazonaws.com`;
	return async (name: string): Promise<Uint8Array | null> => {
		if (!BUILT_NAME.test(name)) return null;
		const path = `/${RELEASED_ASSETS_PREFIX}${name}`;
		const { headers } = signAwsRequest({
			method: "GET",
			host,
			path,
			headers: { "x-amz-content-sha256": EMPTY_BODY },
			region: options.region,
			service: "s3",
			credentials: await options.credentials(),
			stamp: new Date(now()).toISOString().replace(/[-:]|\.\d{3}/g, ""),
		});
		const response = await fetcher(`https://${host}${path}`, {
			headers,
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!response.ok) {
			await response.body?.cancel();
			return null;
		}
		return new Uint8Array(await response.arrayBuffer());
	};
}
