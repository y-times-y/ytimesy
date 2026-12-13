import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import RemoteBrowserInspector, { pagePoint } from "./remote-browser-inspector";

it("a click on the fitted picture lands on the same spot of the page", () => {
	const page = { width: 1200, height: 800 };
	// A 600 x 600 box: the picture is 600 x 400, centered (100 px above and below).
	const box = { left: 10, top: 20, width: 600, height: 600 };
	expect(pagePoint({ x: 10, y: 120 }, box, page)).toEqual({ x: 0, y: 0 });
	expect(pagePoint({ x: 310, y: 320 }, box, page)).toEqual({ x: 600, y: 400 });
	expect(pagePoint({ x: 610, y: 520 }, box, page)).toEqual({ x: 1200, y: 800 });
	// Outside the picture (the band above it): nothing.
	expect(pagePoint({ x: 310, y: 60 }, box, page)).toBeNull();
});

it("starts as one plain line, with Take control", () => {
	const html = renderToStaticMarkup(
		createElement(RemoteBrowserInspector, {
			browser: {
				watch: () => () => undefined,
				control: async () => undefined,
				input: () => undefined,
				navigate: async () => undefined,
			},
		}),
	);
	expect(html).toContain("Reading the page on your computer…");
	expect(html).toContain("Take control");
});
