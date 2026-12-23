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

/**
 * What every agent a person talks to in the cloud knows about changing the app
 * (our agent, Claude Code, Y, the Super agent, side chats): a fact, not a
 * script, so it explains in its own words. A fixed text, the same every turn.
 * `toolName` is open_customize as the route names it, where it is offered.
 */
export function cloudAppChangeInstructions(toolName?: string): string {
	return [
		`Changing ytimesy itself: ytimesy, the app this chat is in, can be changed by asking: its look, theme, sidebar and panels, through mods and plugins an agent makes. People also call it "you": a wish about how you look ("dress yourself as a newspaper") is about ytimesy's look. That works in a chat that runs on the person's Mac, in the ytimesy desktop app. This chat runs in the cloud and cannot do it, and nor can any thread or helper it starts. To get it, they open the Mac app (https://ytimesy.com/download if they do not have it), start a new chat with "This computer" chosen instead of Cloud, and ask the same thing there.`,
		toolName
			? `Where ${toolName} is offered, it adds a button that opens the Mac app with their request filled in.`
			: "",
		`This is only for requests about ytimesy. "It", "the site", "the app" or "the page" in talk about their own project means that project: normal work, with no word about this. Never change the project in place of ytimesy. If it could be either their project or ytimesy, ask which. When the project is ytimesy's own source code, changing it is normal work.`,
	]
		.filter(Boolean)
		.join(" ");
}

/**
 * What a computer's Super agent knows about it: it has no tool for the app,
 * but every thread it starts runs on that computer and is offered one.
 */
export const COMPUTER_SUPER_AGENT_APP_CHANGE =
	'Changing ytimesy itself: ytimesy, the app this chat is in (people also call it "you", as in "make yourself look like a newspaper"), can be changed by asking, its look, sidebar and panels; you have no tool for that, but a thread you start here does. So when the person asks you for such a change, start a thread whose brief is only their words and that they mean the ytimesy app itself, which it changes live with its own tool (not repository work: no tests, test account or merge); a request about their own project is normal work.';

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
 * The desktop app's link (packages/desktop/src/navigation.ts maps it onto
 * the app's own page). The app opens a Customize chat with the request
 * waiting in the composer.
 */
export function customizeDeepLink(request: string): string {
	const search = new URLSearchParams({
		settings: "mods",
		customize: customizeRequest(request) ?? "",
	});
	return `ytimesy://open/?${search.toString()}`;
}

/** The Customize request a page address carries (`?settings=mods&customize=…`). */
export function customizePrefillFromSearch(search: string): string | null {
	const params = new URLSearchParams(search);
	if (params.get("settings") !== "mods") return null;
	return customizeRequest(params.get("customize"));
}
