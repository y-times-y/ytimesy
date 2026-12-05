/**
 * Repeated GitHub reads of the same fact (a repository's default branch, a
 * branch's tip) made by every chat and every turn, shared across isolates
 * with the mechanism of the git proxy's repository-access check
 * (edge/git-repository-access.ts): the Workers Cache API where it exists
 * (`caches.default`), else this isolate's memory only, with concurrent callers
 * sharing one call.
 *
 * Only an answer GitHub gave is kept: an error, a refusal or an absent value
 * (null) is never stored, so a new grant or a new branch shows at once. Never
 * use this for a read that decides a write or a merge.
 *
 * The key is a hash of the namespace and the caller's non-secret identifying
 * tuple (include the user for anything the user's own token decides). No id
 * appears in the shared cache's URL.
 */
export type SharedReadStore = {
	match(request: Request): Promise<Response | undefined>;
	put(request: Request, response: Response): Promise<void>;
};

const SHARED_ORIGIN = "https://github-read.internal";
const MAX_ENTRIES = 500;

/** `caches.default` on the edge Worker, null elsewhere. */
function workerCache(): SharedReadStore | null {
	const caches = (globalThis as { caches?: { default?: SharedReadStore } })
		.caches;
	return caches?.default ?? null;
}

async function sha256Hex(text: string) {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(text),
	);
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

export type SharedReadOptions = {
	/** What is read, e.g. "default-branch"; keeps different reads apart. */
	readonly namespace: string;
	/** The non-secret tuple that identifies the fact (user, installation, repository, branch). */
	readonly key: readonly (string | number)[];
	readonly ttlSeconds: number;
};

export function createSharedGithubReads({
	now = Date.now,
	shared,
}: {
	now?: () => number;
	/** Omitted: the Workers cache when there is one. Null: memory only. */
	shared?: SharedReadStore | null;
} = {}) {
	const entries = new Map<
		string,
		{ readonly value: Promise<unknown>; readonly expiresAt: number }
	>();
	return {
		/**
		 * The kept answer, else `load`'s. A null from `load` is returned but not kept.
		 * Behaves exactly like `load()` on a miss.
		 */
		read<T>(
			options: SharedReadOptions,
			load: () => Promise<T | null>,
		): Promise<T | null> {
			const id = JSON.stringify([options.namespace, ...options.key]);
			const cached = entries.get(id);
			if (cached && cached.expiresAt > now())
				return cached.value as Promise<T | null>;
			entries.delete(id);
			for (const [entry, { expiresAt }] of entries)
				if (expiresAt <= now()) entries.delete(entry);
			while (entries.size >= MAX_ENTRIES) {
				const oldest = entries.keys().next().value;
				if (oldest === undefined) break;
				entries.delete(oldest);
			}
			const store = shared === undefined ? workerCache() : shared;
			const value = (async () => {
				const request = store
					? await sha256Hex(id)
							.then((hash) => new Request(`${SHARED_ORIGIN}/${hash}`))
							.catch(() => null)
					: null;
				if (store && request) {
					const hit = await store.match(request).catch(() => undefined);
					if (hit)
						try {
							return (await hit.json()) as T;
						} catch {
							// An unreadable entry is a miss.
						}
				}
				const fresh = await load();
				if (store && request && fresh !== null && fresh !== undefined)
					await store
						.put(
							request,
							new Response(JSON.stringify(fresh), {
								headers: {
									"cache-control": `max-age=${options.ttlSeconds}`,
								},
							}),
						)
						.catch(() => undefined);
				return fresh;
			})();
			entries.set(id, {
				value,
				expiresAt: now() + options.ttlSeconds * 1000,
			});
			value.then(
				(answer) => {
					if (answer === null || answer === undefined)
						if (entries.get(id)?.value === value) entries.delete(id);
				},
				() => {
					if (entries.get(id)?.value === value) entries.delete(id);
				},
			);
			return value;
		},
	};
}

/** This isolate's reads. */
export const githubReads = createSharedGithubReads();

/** A repository's default branch NAME: slow to change, kept a minute. */
export const DEFAULT_BRANCH_TTL_SECONDS = 60;
/** A branch tip that PINS a new chat's base: it can move, kept 20 s. */
export const BRANCH_TIP_TTL_SECONDS = 20;
