import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ModsSettings } from "./mods-settings";

it("does not ask you to describe a change", () => {
	const html = renderToStaticMarkup(<ModsSettings />);
	expect(html).not.toContain("Describe what you want to change");
	expect(html).toContain(">Mods<");
	expect(html).toContain("Make the app your own.");
});
