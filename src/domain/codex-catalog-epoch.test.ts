import { describe, expect, it } from "vitest";
import {
	CODEX_CATALOG_EPOCH,
	CODEX_CATALOG_REFRESH_AFTER_MS,
	codexCatalogStorageKey,
} from "./codex-catalog-epoch";
import { PINNED_CODEX_CLI_VERSION } from "./guest-cli-pin";

describe("Codex catalog saved-copy key", () => {
	it("is user + pinned CLI version + epoch", () => {
		expect(codexCatalogStorageKey("u1")).toBe(
			`ytimesy:codex-catalog:u1:${PINNED_CODEX_CLI_VERSION}:${CODEX_CATALOG_EPOCH}`,
		);
	});

	it("documents the bump workflow: a new epoch or pin is a new key, so every saved copy is re-read once", () => {
		const before = codexCatalogStorageKey("u1");
		expect(codexCatalogStorageKey("u1", CODEX_CATALOG_EPOCH + 1)).not.toBe(
			before,
		);
		expect(codexCatalogStorageKey("u1", CODEX_CATALOG_EPOCH, "9.9.9")).not.toBe(
			before,
		);
		expect(codexCatalogStorageKey("u2")).not.toBe(before);
	});

	it("re-checks a saved copy after an hour, so a plan's new model appears by itself", () => {
		// A plan's new model shows within the hour with nothing to click (the
		// server shares one read per 15 minutes, so this costs ChatGPT little).
		expect(CODEX_CATALOG_REFRESH_AFTER_MS).toBe(3600_000);
	});
});
