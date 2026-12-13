import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { RemoteLiveSession } from "#/domain/desktop-bridge";
import { RemoteSessionsLine } from "./remote-sessions-banner";

/**
 * The app on a computer says when another device holds a terminal or the
 * built-in browser here: one short line, what exactly in its tooltip, and
 * Stop.
 */
const session = (over: Partial<RemoteLiveSession> = {}): RemoteLiveSession => ({
	kind: "terminal",
	viewerId: "viewer-1",
	label: "Chrome on Mac",
	chatId: "c1",
	...over,
});
const render = (sessions: readonly RemoteLiveSession[]) =>
	renderToStaticMarkup(
		createElement(RemoteSessionsLine, { sessions, onStop: () => undefined }),
	);

it("shows nothing when no other device holds anything here", () => {
	expect(render([])).toBe("");
});

it("names the browser in one line, says what it holds in the tooltip, and offers Stop", () => {
	const html = render([session(), session({ kind: "browser", chatId: "c2" })]);
	expect(html).toContain("Chrome on Mac is using this computer");
	expect(html).toContain('title="Terminal, Control browser"');
	expect(html).toContain(">Stop<");
	expect(html).toContain('role="status"');
});

it("counts the browsers when more than one is here", () => {
	const html = render([
		session(),
		session({ viewerId: "viewer-2", label: "Safari on iPhone" }),
	]);
	expect(html).toContain("2 browsers are using this computer");
	expect(html).toContain("Chrome on Mac: Terminal");
	expect(html).toContain("Safari on iPhone: Terminal");
});
