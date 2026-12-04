import { describe, expect, it } from "vitest";
import {
	LOCAL_TERMINAL_MESSAGES,
	localTerminalState,
	localTerminalTabHiddenOnWeb,
} from "./local-terminal";

const base = {
	hydrated: true,
	placementPending: false,
	hasLocal: true,
	hasTerminalBridge: true,
};

describe("what the Terminal tab of a chat on a computer shows", () => {
	it("waits, in the terminal's own box, until the page and the chat's place are known", () => {
		expect(localTerminalState({ ...base, hydrated: false })).toBe("waiting");
		expect(localTerminalState({ ...base, placementPending: true })).toBe(
			"waiting",
		);
	});

	it("opens the shell in the app on the computer the chat runs on", () => {
		expect(localTerminalState(base)).toBe("ready");
	});

	it("says to open the chat on its computer anywhere else", () => {
		expect(localTerminalState({ ...base, hasLocal: false })).toBe("elsewhere");
	});

	it("says to update an app that has no terminal yet", () => {
		expect(localTerminalState({ ...base, hasTerminalBridge: false })).toBe(
			"update",
		);
	});

	it("has one short sentence for each", () => {
		for (const text of Object.values(LOCAL_TERMINAL_MESSAGES)) {
			expect(text.length).toBeLessThan(90);
			expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
		}
	});
});

describe("whether the tab is in the strip on the first paint", () => {
	it("is hidden in a web browser and shown in the app, by the page's own mark", () => {
		// CSS keys it on html[data-desktop], which the preload's boot script sets
		// before the first paint; the tab itself is always in the server's HTML.
		expect(localTerminalTabHiddenOnWeb).toBe("inspector-tab-desktop-only");
	});
});
