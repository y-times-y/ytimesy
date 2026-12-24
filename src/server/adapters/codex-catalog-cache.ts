import { type Catalog, catalogSchema } from "#/domain/codex-catalog";
import { PINNED_CODEX_CLI_VERSION } from "#/domain/guest-cli-pin";
import { catalogIsShared } from "../services/codex-catalog-home";
import { database } from "./database";

/**
 * The shared copy as stored: the catalog with the client version it was read
 * as. The catalog depends on that version (a model can need a newer client),
 * so during a rollout an old server's read must never be served to a new one.
 */
export function sharedCatalogRow(catalog: Catalog, clientVersion: string) {
	return { clientVersion, catalog };
}

/** The stored copy if it was read as this client version, else null. */
export function sharedCatalogFromRow(
	raw: unknown,
	clientVersion: string,
): Catalog | null {
	if (!raw || typeof raw !== "object") return null;
	const row = raw as { clientVersion?: unknown; catalog?: unknown };
	if (row.clientVersion !== clientVersion) return null;
	const parsed = catalogSchema.safeParse(row.catalog);
	return parsed.success ? parsed.data : null;
}

/** One account's model catalog as last read, shared by every Worker instance. */
export type SharedCatalog = { catalog: Catalog; fetchedAt: number };

/**
 * The shared copy, or null: none yet, unreadable, or the table is not there
 * (the migration has not run). Never throws: a turn must not depend on it.
 */
export async function readSharedCatalog(
	userId: string,
): Promise<SharedCatalog | null> {
	if (!catalogIsShared()) return null;
	try {
		const result = await database().query<{
			catalog: unknown;
			fetched_at: Date;
		}>(
			"select catalog, fetched_at from codex_catalog_cache where user_id = $1",
			[userId],
		);
		const row = result.rows[0];
		if (!row) return null;
		const catalog = sharedCatalogFromRow(row.catalog, PINNED_CODEX_CLI_VERSION);
		return catalog
			? { catalog, fetchedAt: new Date(row.fetched_at).getTime() }
			: null;
	} catch {
		return null;
	}
}

/** Keeps the catalog just read as the shared copy; a failed write is ignored. */
export async function writeSharedCatalog(
	userId: string,
	catalog: Catalog,
): Promise<void> {
	if (!catalogIsShared()) return;
	try {
		await database().query(
			`insert into codex_catalog_cache (user_id, catalog, fetched_at)
			 values ($1, $2::jsonb, now())
			 on conflict (user_id) do update set catalog = excluded.catalog, fetched_at = excluded.fetched_at`,
			[
				userId,
				JSON.stringify(sharedCatalogRow(catalog, PINNED_CODEX_CLI_VERSION)),
			],
		);
	} catch {
		// Optional: the in-memory copy still serves this instance.
	}
}
