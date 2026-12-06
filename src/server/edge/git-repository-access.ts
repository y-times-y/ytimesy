import { isLoadUserId } from "../../domain/test-account";
import { repositoryAccessCache } from "../adapters/github/repository-access-cache";

/**
 * A git clone is several requests (refs, then the pack), and the proxy
 * re-checked the user's repository access with GitHub's API on every one.
 * Thirty users cloning at once failed about one request in four at
 * `repository-access` (2026-12-05). Reads reuse a granted check for a minute
 * per user, installation and repository; a push is always checked fresh, and a
 * refusal is never kept (repository-access-cache.ts).
 *
 * The edge Worker runs many isolates, each with an empty memory, so an
 * in-memory cache alone barely helped. Where the Workers Cache API exists
 * (`caches.default`) a granted read is also stored there, so every isolate in
 * the data center shares it; the Node origin has one process and keeps the
 * in-memory cache only.
 */
const gitReads = repositoryAccessCache<unknown>();

/** The part of the Workers Cache API this uses. */
export type SharedAccessCache = {
	match(request: Request): Promise<Response | undefined>;
	put(request: Request, response: Response): Promise<void>;
};

const SHARED_TTL_SECONDS = 60;
const SHARED_ORIGIN = "https://git-access.internal";

/** `caches.default` on the edge Worker, null elsewhere. */
function workerCache(): SharedAccessCache | null {
	const caches = (globalThis as { caches?: { default?: SharedAccessCache } })
		.caches;
	return caches?.default ?? null;
}

/** A synthetic URL whose path is a hash, so no user or repository id is in the cache key. */
async function sharedRequest(key: {
	userId: string;
	installationId: number;
	repositoryId: number;
}) {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(
			`${key.userId}:${key.installationId}:${key.repositoryId}`,
		),
	);
	const hash = Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
	return new Request(`${SHARED_ORIGIN}/${hash}`);
}

export function gitRepositoryAccess<T>(
	input: {
		readonly access: "read" | "write";
		readonly userId: string;
		readonly installationId: number;
		readonly repositoryId: number;
	},
	check: () => Promise<T>,
	cache: {
		access(
			key: { userId: string; installationId: number; repositoryId: number },
			check: () => Promise<T>,
		): Promise<T>;
	} = gitReads as never,
	shared: SharedAccessCache | null = workerCache(),
): Promise<T> {
	if (input.access === "write") return check();
	const key = {
		// The synthetic load users (ytimesy-load-N) all use one installation and repository: they share one entry, so
		// 100 of them do not each re-check every minute and spend the installation's hourly GitHub budget. Real users
		// keep their own.
		userId: isLoadUserId(input.userId) ? "ytimesy-load" : input.userId,
		installationId: input.installationId,
		repositoryId: input.repositoryId,
	};
	if (!shared) return cache.access(key, check);
	// The in-memory cache still wraps the shared lookup, so concurrent requests
	// in one isolate share one lookup and one check.
	return cache.access(key, async () => {
		const request = await sharedRequest(key).catch(() => null);
		if (request) {
			const hit = await shared.match(request).catch(() => undefined);
			if (hit)
				try {
					return (await hit.json()) as T;
				} catch {
					// An unreadable entry is a miss.
				}
		}
		const granted = await check();
		if (request)
			await shared
				.put(
					request,
					new Response(JSON.stringify(granted), {
						headers: { "cache-control": `max-age=${SHARED_TTL_SECONDS}` },
					}),
				)
				.catch(() => undefined);
		return granted;
	});
}
