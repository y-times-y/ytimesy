import { expect, it } from "vitest";
import { createRemoteSessions } from "./remote-sessions.ts";

/**
 * What other devices hold live on this computer (a terminal, control of the
 * built-in browser), for the banner with Stop: listed together, cut when the
 * browser is revoked or loses the scope, and all stopped from one click.
 */
function kinds() {
	const terminal = {
		sessions: [
			{ viewerId: "v1", label: "Chrome on Mac", chatId: "c1" },
			{ viewerId: "v2", label: "Safari on iPhone", chatId: "c2" },
		],
		closed: [] as string[],
		live() {
			return this.sessions;
		},
		closeViewer(viewerId: string) {
			this.closed.push(viewerId);
			this.sessions = this.sessions.filter((s) => s.viewerId !== viewerId);
			return 1;
		},
		closeAll() {
			this.closed.push("*");
			this.sessions = [];
		},
		onChange: () => () => undefined,
	};
	const browser = {
		sessions: [{ viewerId: "v1", label: "Chrome on Mac", chatId: "c1" }],
		closed: [] as string[],
		live() {
			return this.sessions;
		},
		closeViewer(viewerId: string) {
			this.closed.push(viewerId);
			this.sessions = this.sessions.filter((s) => s.viewerId !== viewerId);
			return 1;
		},
		closeAll() {
			this.closed.push("*");
			this.sessions = [];
		},
		onChange: () => () => undefined,
	};
	return { terminal, browser };
}

it("lists every live session with its kind", () => {
	const { terminal, browser } = kinds();
	const sessions = createRemoteSessions({ terminal, browser });
	expect(sessions.live()).toEqual([
		{ kind: "terminal", viewerId: "v1", label: "Chrome on Mac", chatId: "c1" },
		{
			kind: "terminal",
			viewerId: "v2",
			label: "Safari on iPhone",
			chatId: "c2",
		},
		{ kind: "browser", viewerId: "v1", label: "Chrome on Mac", chatId: "c1" },
	]);
});

it("a revoked browser loses every session at once", () => {
	const { terminal, browser } = kinds();
	const sessions = createRemoteSessions({ terminal, browser });
	sessions.accessChanged({ kind: "revoked", viewerId: "v1" });
	expect(terminal.closed).toEqual(["v1"]);
	expect(browser.closed).toEqual(["v1"]);
});

it("a browser that loses a scope loses only that scope's sessions", () => {
	const { terminal, browser } = kinds();
	const sessions = createRemoteSessions({ terminal, browser });
	sessions.accessChanged({
		kind: "scopes",
		viewerId: "v1",
		scopes: ["read", "chat", "browser"],
	});
	expect(terminal.closed).toEqual(["v1"]);
	expect(browser.closed).toEqual([]);
	sessions.accessChanged({
		kind: "scopes",
		viewerId: "v2",
		scopes: ["read", "chat", "terminal"],
	});
	expect(terminal.closed).toEqual(["v1"]);
	expect(browser.closed).toEqual(["v2"]);
});

it("Stop ends every session", () => {
	const { terminal, browser } = kinds();
	const sessions = createRemoteSessions({ terminal, browser });
	sessions.stopAll();
	expect(sessions.live()).toEqual([]);
	expect(terminal.closed).toEqual(["*"]);
	expect(browser.closed).toEqual(["*"]);
});
