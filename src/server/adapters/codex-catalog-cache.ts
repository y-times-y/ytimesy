import { type Catalog, catalogSchema } from "#/domain/codex-catalog";
import { database } from "./database";

/** One account's model catalog as last read, shared by every Worker instance and box. */
export type SharedCatalog = { catalog: Catalog; fetchedAt: number };

/**
 * The shared copy, or null: none yet, unreadable, or the table is not there
 * (the migration has not run). Never throws: a turn must not depend on it.
 */
export async function readSharedCatalog(
	userId: string,
): Promise<SharedCatalog | null> {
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
		const parsed = catalogSchema.safeParse(row.catalog);
		return parsed.success
			? { catalog: parsed.data, fetchedAt: new Date(row.fetched_at).getTime() }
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
	try {
		await database().query(
			`insert into codex_catalog_cache (user_id, catalog, fetched_at)
			 values ($1, $2::jsonb, now())
			 on conflict (user_id) do update set catalog = excluded.catalog, fetched_at = excluded.fetched_at`,
			[userId, JSON.stringify(catalog)],
		);
	} catch {
		// Optional: the in-memory copy still serves this instance.
	}
}
