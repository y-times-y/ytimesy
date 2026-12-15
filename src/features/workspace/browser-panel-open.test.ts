import { describe, expect, it } from "vitest";
import { browserWantAnswer } from "./browser-panel-open";

// The owner's rule: the browser shows up only when the task needs it, and a
// page the agent opens while the person looks elsewhere never takes over what
// they are looking at. The app only hears a "want" when the agent's own
// navigation opened a page (packages/desktop/src/browser/service.ts).
describe("what the app does when the agent's navigation opens a page", () => {
	const foreground = {
		inspectorOpen: false,
		activeView: "overview",
		visible: true,
	};

	it("opens the Browser tab when the person is in this chat and the side panel is closed", () => {
		expect(browserWantAnswer(foreground)).toBe("open");
	});

	it("opens it from the Overview, which is not something the person picked", () => {
		expect(browserWantAnswer({ ...foreground, inspectorOpen: true })).toBe(
			"open",
		);
	});

	it("does nothing when the Browser tab is already showing", () => {
		expect(
			browserWantAnswer({
				...foreground,
				inspectorOpen: true,
				activeView: "browser",
			}),
		).toBe("none");
	});

	it("only shows the indicator when the person is looking at another tab (Files, Terminal, Diff)", () => {
		for (const activeView of ["files", "terminal", "diff", "pr", "canvas"])
			expect(
				browserWantAnswer({ ...foreground, inspectorOpen: true, activeView }),
			).toBe("indicate");
	});

	it("only shows the indicator when the app's window is not visible (minimized, another space)", () => {
		expect(browserWantAnswer({ ...foreground, visible: false })).toBe(
			"indicate",
		);
		expect(
			browserWantAnswer({
				inspectorOpen: true,
				activeView: "browser",
				visible: false,
			}),
		).toBe("none");
	});
});
