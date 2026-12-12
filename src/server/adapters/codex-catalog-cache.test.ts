import { expect, it } from "vitest";
import { sharedCatalogFromRow, sharedCatalogRow } from "./codex-catalog-cache";

const catalog = {
	models: [
		{
			slug: "gpt-6.3-astra",
			visibility: "list",
			minimal_client_version: "0.177.0",
		},
	],
};

it("keeps the client version a shared copy was read as, and serves it only to that version", () => {
	const row = sharedCatalogRow(catalog as never, "0.177.3");
	expect(sharedCatalogFromRow(row, "0.177.3")?.models[0]?.slug).toBe(
		"gpt-6.3-astra",
	);
	// A copy an older server read as another client version lists other models: never served.
	expect(
		sharedCatalogFromRow(
			sharedCatalogRow(catalog as never, "0.169.0"),
			"0.177.3",
		),
	).toBeNull();
});

it("treats a copy saved before versions were kept as missing", () => {
	expect(sharedCatalogFromRow(catalog, "0.177.3")).toBeNull();
	expect(sharedCatalogFromRow(null, "0.177.3")).toBeNull();
	expect(
		sharedCatalogFromRow(
			{ clientVersion: "0.177.3", catalog: { nope: 1 } },
			"0.177.3",
		),
	).toBeNull();
});
