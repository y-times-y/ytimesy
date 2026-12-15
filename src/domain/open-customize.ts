import type { DynamicToolCallItem } from "./session-item";

/**
 * Changing ytimesy's own interface from a chat. Styles, mods and plugins are
 * made in the desktop app's Customize chat (Settings, Mods), which works in
 * the app's mods folder; a chat elsewhere (the web, a cloud machine, another
 * project on the computer) has no way to change the app. Its agent says so
 * with one card: Open Customize, with the request.
 */
export const OPEN_CUSTOMIZE_TOOL = "open_customize";

/** The most characters of a request the card carries and the box takes. */
export const CUSTOMIZE_REQUEST_LIMIT = 500;

/** The chat agent's rule, in the tool name the route offers. */
export function customizeInstructions(
	toolName: string = OPEN_CUSTOMIZE_TOOL,
): string {
	return `Changing ytimesy itself: ytimesy's own interface (its sidebar, panels, theme, layout) changes only through Customize in the desktop app (Settings, Mods), never by editing code in a chat. When the user asks to change ytimesy itself ("ytimesy's sidebar", "this app", "add a panel to ytimesy"), edit nothing: call ${toolName} with their request and reply in one short line. A request about the user's own project UI ("my app's sidebar") is normal coding work. If it is unclear which they mean, ask one short question: "Your project, or ytimesy itself?" Not this rule: in the app's customizations folder (its AGENTS.md is "Customizations for ytimesy") you are Customize, so make the change there; and in ytimesy's own source code, changes are normal coding work.`;
}

/** The name a route gives the tool: the harness's own, or Claude Code's `mcp__<server>__open_customize`. */
function isOpenCustomizeTool(name: string) {
	return (
		name === OPEN_CUSTOMIZE_TOOL ||
		(name.startsWith("mcp__") && name.endsWith(`__${OPEN_CUSTOMIZE_TOOL}`))
	);
}

/** A request as the card and the box take it: trimmed, capped, or null when empty. */
export function customizeRequest(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const text = value.trim().slice(0, CUSTOMIZE_REQUEST_LIMIT);
	return text ? text : null;
}

/** The request of an open_customize call (its card), or null for anything else. */
export function customizeRequestOf(item: DynamicToolCallItem): string | null {
	if (!isOpenCustomizeTool(item.tool) || item.status === "failed") return null;
	try {
		const input = JSON.parse(item.input ?? "") as { request?: unknown };
		return customizeRequest(input?.request);
	} catch {
		return null;
	}
}

/**
 * The desktop app's link to Settings, Mods with the request in the Customize
 * box (packages/desktop/src/navigation.ts maps it onto the app's own page).
 * The box is only filled: the person reads it and presses Customize.
 */
export function customizeDeepLink(request: string): string {
	const search = new URLSearchParams({
		settings: "mods",
		customize: customizeRequest(request) ?? "",
	});
	return `ytimesy://open/?${search.toString()}`;
}

/** The Customize box's text a page address carries (`?settings=mods&customize=…`). */
export function customizePrefillFromSearch(search: string): string | null {
	const params = new URLSearchParams(search);
	if (params.get("settings") !== "mods") return null;
	return customizeRequest(params.get("customize"));
}
