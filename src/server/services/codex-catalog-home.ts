/**
 * Whether this process may use the shared copy of a plan's model list
 * (adapters/codex-catalog-cache.ts). A turn runner box has no database: it
 * keeps only its own copy. Apart, so the box can say so without loading the
 * database adapter.
 */
let shared = true;

export function keepCatalogInProcessOnly() {
	shared = false;
}

export function catalogIsShared() {
	return shared;
}
