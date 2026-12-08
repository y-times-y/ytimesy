/**
 * The newest public version of each CLI, read straight from npm's public
 * registry on this computer: `GET <registry>/<package>/latest`. The request
 * carries no account, no cookie and nothing about this computer (only the
 * package name); the answer is kept for hours in a small file, so it is read
 * a few times a day at most. Offline, a slow registry or a bad answer leaves
 * the last known versions (or none): it never throws and never blocks.
 */
import fs from "node:fs";
import path from "node:path";
import {
	CLI_IDS,
	CLI_INFO,
	type CliId,
} from "../../../../../src/domain/cli-tools.ts";

export const DEFAULT_REGISTRY = "https://registry.npmjs.org";
export const LATEST_TTL_MS = 6 * 60 * 60_000;
export const LATEST_RETRY_MS = 15 * 60_000;
export const LATEST_TIMEOUT_MS = 5_000;
const MAX_BYTES = 512 * 1024;

export type LatestVersions = Partial<Record<CliId, string>>;

type CacheFile = {
	readonly base: string;
	readonly fetchedAt: number;
	readonly versions: LatestVersions;
};

export type Latest = {
	/** What is known now (cache or last read); never waits. */
	known(): LatestVersions;
	/** Reads the registry unless the kept answer is fresh (or `force`). */
	refresh(force?: boolean): Promise<{
		readonly versions: LatestVersions;
		readonly registry: "ok" | "offline";
	}>;
	/** Whether a read has been tried or the cache answered since start. */
	readonly settled: () => boolean;
};

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

async function readLimited(response: Response): Promise<string> {
	const reader = response.body?.getReader();
	if (!reader) return "";
	const parts: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > MAX_BYTES) {
			await reader.cancel().catch(() => undefined);
			throw new Error("too large");
		}
		parts.push(value);
	}
	return Buffer.concat(parts).toString("utf8");
}

export function createLatest(input: {
	readonly base?: string;
	readonly cacheFile?: string;
	readonly fetch?: typeof fetch;
	readonly now?: () => number;
}): Latest {
	const base = (input.base ?? DEFAULT_REGISTRY).replace(/\/+$/, "");
	const now = input.now ?? Date.now;
	const doFetch = input.fetch ?? fetch;
	let versions: LatestVersions = {};
	let fetchedAt = 0;
	let triedAt = 0;
	let settled = false;
	let inFlight: ReturnType<Latest["refresh"]> | undefined;
	let lastRegistry: "ok" | "offline" = "offline";
	try {
		if (input.cacheFile) {
			const cached = JSON.parse(
				fs.readFileSync(input.cacheFile, "utf8"),
			) as CacheFile;
			if (cached.base === base && typeof cached.fetchedAt === "number") {
				versions = Object.fromEntries(
					CLI_IDS.flatMap((id) => {
						const value = cached.versions?.[id];
						return typeof value === "string" && VERSION.test(value)
							? [[id, value]]
							: [];
					}),
				);
				fetchedAt = cached.fetchedAt;
				settled = Object.keys(versions).length > 0;
				lastRegistry = settled ? "ok" : "offline";
			}
		}
	} catch {
		// No kept answer: the first read makes one.
	}
	const readOne = async (id: CliId): Promise<string | null> => {
		try {
			const response = await doFetch(
				`${base}/${CLI_INFO[id].npmPackage}/latest`,
				{
					method: "GET",
					headers: { Accept: "application/json" },
					credentials: "omit",
					redirect: "error",
					signal: AbortSignal.timeout(LATEST_TIMEOUT_MS),
				},
			);
			if (!response.ok) return null;
			const body = JSON.parse(await readLimited(response)) as {
				name?: unknown;
				version?: unknown;
			};
			return body.name === CLI_INFO[id].npmPackage &&
				typeof body.version === "string" &&
				VERSION.test(body.version)
				? body.version
				: null;
		} catch {
			return null;
		}
	};
	const refresh: Latest["refresh"] = async (force = false) => {
		const time = now();
		const fresh = time - fetchedAt < LATEST_TTL_MS && fetchedAt > 0;
		const backingOff = time - triedAt < LATEST_RETRY_MS && triedAt > 0;
		if (!force && (fresh || backingOff))
			return { versions, registry: lastRegistry };
		if (inFlight) return inFlight;
		inFlight = (async () => {
			triedAt = now();
			const read = await Promise.all(
				CLI_IDS.map(async (id) => [id, await readOne(id)] as const),
			);
			const got = read.flatMap(([id, version]) =>
				version ? [[id, version] as const] : [],
			);
			settled = true;
			if (got.length > 0) {
				versions = { ...versions, ...Object.fromEntries(got) };
				fetchedAt = now();
				lastRegistry = "ok";
				if (input.cacheFile) {
					try {
						fs.mkdirSync(path.dirname(input.cacheFile), { recursive: true });
						fs.writeFileSync(
							input.cacheFile,
							JSON.stringify({ base, fetchedAt, versions } satisfies CacheFile),
							{ mode: 0o600 },
						);
					} catch {
						// The kept copy is a convenience only.
					}
				}
			} else lastRegistry = "offline";
			return { versions, registry: lastRegistry };
		})().finally(() => {
			inFlight = undefined;
		});
		return inFlight;
	};
	return { known: () => versions, refresh, settled: () => settled };
}
