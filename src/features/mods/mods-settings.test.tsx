import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { CUSTOMIZE_REQUEST_LIMIT } from "#/domain/open-customize";
import { LOOKS } from "./looks";
import { MOD_IDEAS } from "./mod-ideas";
import { ModsSettings } from "./mods-settings";

/** The desktop app's mods service, as far as drawing the page asks. */
const FULL_BRIDGE = {
	previewInstall: async () => null,
	setAllowPlugins: async () => undefined,
	add: async () => undefined,
};
const DESKTOP_WINDOW = { ytimesyDesktop: { version: 1, mods: FULL_BRIDGE } };

it("does not ask you to describe a change", () => {
	const html = renderToStaticMarkup(<ModsSettings />);
	expect(html).not.toContain("Describe what you want to change");
	expect(html).toContain(">Mods<");
	expect(html).toContain("Make the app your own.");
});

it("is rows, and one picture for each look; no sub-headings", () => {
	const html = renderToStaticMarkup(<ModsSettings />);
	expect(html).toContain(">Safe mode<");
	expect(html.match(/<img/g)).toHaveLength(LOOKS.length + 1);
	expect(html.match(/data-mods-look=/g)).toHaveLength(LOOKS.length + 1);
	expect(html).not.toContain("<h4");
	expect(html).not.toContain("Full-access plugins");
	expect(html).not.toContain("mods-contrast-rows");
});

it("offers no ready-made mods and no install by address, on the web or in the app", () => {
	for (const desktop of [false, true]) {
		if (desktop) vi.stubGlobal("window", DESKTOP_WINDOW);
		const html = renderToStaticMarkup(<ModsSettings />);
		vi.unstubAllGlobals();
		expect(html).not.toContain('data-mods="examples"');
		expect(html).not.toContain('data-mods="install"');
		expect(html).not.toContain("git address");
	}
});

it("offers a few ideas to ask for in the desktop app; the web cannot make changes, so it shows none", () => {
	expect(renderToStaticMarkup(<ModsSettings />)).not.toContain(
		'data-mods="ideas"',
	);
	vi.stubGlobal("window", DESKTOP_WINDOW);
	const html = renderToStaticMarkup(<ModsSettings />);
	vi.unstubAllGlobals();
	expect(html).toContain('data-mods="ideas"');
	expect(html.match(/data-mods-idea=/g)).toHaveLength(MOD_IDEAS.length);
	expect(MOD_IDEAS.length).toBeGreaterThanOrEqual(3);
	expect(MOD_IDEAS.length).toBeLessThanOrEqual(4);
	for (const idea of MOD_IDEAS)
		expect(idea.request.length, idea.name).toBeLessThanOrEqual(
			CUSTOMIZE_REQUEST_LIMIT,
		);
});
