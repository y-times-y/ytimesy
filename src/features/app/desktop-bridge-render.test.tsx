import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { DESKTOP_BRIDGE_VERSION } from "#/domain/desktop-bridge";
import { useDesktopBridge } from "./first-paint";

/**
 * The server has no desktop bridge. A part shown only in the desktop app is
 * left out of the first render while React hydrates, or React finds markup
 * the server never sent and throws the page's HTML away (React error #418 on
 * every load of the app). Rendered on the server with a bridge present is the
 * hydration render: it must match the server's.
 */
function Probe() {
	const bridge = useDesktopBridge();
	return createElement(
		"div",
		null,
		bridge?.computer ? createElement("section", null, "computer use") : null,
		bridge ? "Choose project" : "Choose repository",
	);
}

const global = globalThis as { window?: unknown };
afterEach(() => {
	delete global.window;
});

it("renders what the server renders until hydration ends, with the desktop's bridge present", () => {
	const server = renderToStaticMarkup(createElement(Probe));
	global.window = {
		ytimesyDesktop: { version: DESKTOP_BRIDGE_VERSION, computer: {} },
	};
	expect(renderToStaticMarkup(createElement(Probe))).toBe(server);
});
