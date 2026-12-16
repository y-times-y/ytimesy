/**
 * What the app does when the agent's navigation opened a page in the built-in
 * browser (the desktop app says so once a turn; a call that only reads or
 * waits never asks). The browser shows up only when the task needs it, and
 * never takes over what the person is looking at:
 *
 * - "open": the person is in this chat, the window is visible and the side
 *   panel is closed or on the Overview: the Browser tab opens;
 * - "indicate": the person is on another tab of the panel (Files, Terminal...)
 *   or the window is not visible: a small indicator they can click, nothing
 *   opens and nothing takes focus;
 * - "none": the Browser tab is already showing.
 */
export type BrowserWantAnswer = "open" | "indicate" | "none";

export function browserWantAnswer(input: {
	/** The side panel is open. */
	readonly inspectorOpen: boolean;
	/** The panel's tab ("overview", "files", "browser"...). */
	readonly activeView: string;
	/** The app's page is visible (not minimized or on another space). */
	readonly visible: boolean;
}): BrowserWantAnswer {
	if (input.inspectorOpen && input.activeView === "browser") return "none";
	if (!input.visible) return "indicate";
	if (input.inspectorOpen && input.activeView !== "overview") return "indicate";
	return "open";
}
