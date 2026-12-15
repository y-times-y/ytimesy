import type { ToolSet } from "ai";
import {
	COMPUTER_TOOL_NAMES,
	REQUEST_COMPUTER_USE_TOOL,
} from "#/domain/local-computer";
import { LOCAL_BROWSER_TOOL_NAMES } from "./local-browser-tools";

/**
 * The tools a chat on a computer gets on every surface, lean ones included (a
 * lean surface has no cloud desktop command to reach them by): the desktop
 * app's built-in browser, and opt-in computer use. Taken from the full tool
 * set the turn built, by name.
 */
export function localToolsOnEverySurface(
	originalTools: ToolSet,
	has: {
		readonly browser?: boolean;
		readonly computer?: boolean;
		/** Computer use exists but the person's switch is off: only the way to ask for it. */
		readonly computerOff?: boolean;
	},
): ToolSet {
	const names = new Set<string>([
		...(has.browser ? LOCAL_BROWSER_TOOL_NAMES : []),
		...(has.computer ? COMPUTER_TOOL_NAMES : []),
		...(has.computerOff ? [REQUEST_COMPUTER_USE_TOOL] : []),
	]);
	return Object.fromEntries(
		Object.entries(originalTools).filter(([name]) => names.has(name)),
	) as ToolSet;
}
