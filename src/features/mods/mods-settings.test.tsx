import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ModsSettings } from "./mods-settings";

it("does not ask you to describe a change", () => {
	const html = renderToStaticMarkup(<ModsSettings />);
	expect(html).not.toContain("Describe what you want to change");
	expect(html).toContain(">Mods<");
	expect(html).toContain("Make the app your own.");
});

it("is rows only: safe mode, no screenshots, no sub-headings", () => {
	const html = renderToStaticMarkup(<ModsSettings />);
	expect(html).toContain(">Safe mode<");
	expect(html).not.toContain("<img");
	expect(html).not.toContain("<h4");
	expect(html).not.toContain("Full-access plugins");
	expect(html).not.toContain("mods-contrast-rows");
});
