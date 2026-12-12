import { expect, it } from "vitest";
import { codexPinVerdict } from "../scripts/client-version-watch";

const catalog = {
	models: [
		{
			slug: "gpt-6.3-astra",
			visibility: "list",
			minimal_client_version: "0.177.0",
		},
		{
			slug: "gpt-6.2-sol",
			visibility: "list",
			minimal_client_version: "0.166.0",
		},
		{
			slug: "codex-auto-review",
			visibility: "hide",
			minimal_client_version: "0.98.0",
		},
		{ slug: "gpt-5.5", visibility: "list", minimal_client_version: "0.124.0" },
		{
			slug: "gpt-7-nova",
			visibility: "list",
			minimal_client_version: "0.180.0",
		},
	],
};

it("asks for a bump to the latest stable release when a listed model needs more than the pin", () => {
	const verdict = codexPinVerdict({
		pin: "0.169.0",
		latestStable: "0.181.2",
		catalog,
		knownSlugs: ["gpt-6.3-astra", "gpt-6.2-sol"],
	});
	expect(verdict.bumpTo).toBe("0.181.2");
	expect(verdict.hiddenByPin).toEqual([
		{ slug: "gpt-6.3-astra", needs: "0.177.0" },
		{ slug: "gpt-7-nova", needs: "0.180.0" },
	]);
});

it("names listed models the registry does not have (hidden and retired ones left out)", () => {
	const verdict = codexPinVerdict({
		pin: "0.181.2",
		latestStable: "0.181.2",
		catalog,
		knownSlugs: ["gpt-6.3-astra", "gpt-6.2-sol"],
	});
	expect(verdict.bumpTo).toBeNull();
	expect(verdict.hiddenByPin).toEqual([]);
	expect(verdict.notInRegistry).toEqual(["gpt-7-nova"]);
});

it("never bumps to a release that is itself too old for a listed model", () => {
	const verdict = codexPinVerdict({
		pin: "0.169.0",
		latestStable: "0.179.0",
		catalog,
		knownSlugs: [],
	});
	// 0.179.0 still cannot see gpt-7-nova: bump (it shows 6.3 Astra) but say so.
	expect(verdict.bumpTo).toBe("0.179.0");
	expect(verdict.stillHiddenAfterBump).toEqual([
		{ slug: "gpt-7-nova", needs: "0.180.0" },
	]);
});
