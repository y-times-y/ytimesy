import { type ToolSet, tool } from "ai";
import { z } from "zod";
import {
	CUSTOMIZE_REQUEST_LIMIT,
	customizeRequest,
	OPEN_CUSTOMIZE_TOOL,
} from "#/domain/open-customize";

/**
 * open_customize (src/domain/open-customize.ts): a card in the reply with an
 * Open Customize button. It changes nothing itself; the card's button opens
 * the desktop app's Customize with the request (the web: a ytimesy:// link;
 * the desktop app: the Customize chat).
 */
export function openCustomizeTools(): ToolSet {
	return {
		[OPEN_CUSTOMIZE_TOOL]: tool({
			description:
				"Show the user an Open Customize button: it opens Customize in the ytimesy desktop app (Settings, Mods) with this request filled in. Use it only when the user asks to change ytimesy's own interface, never for their project's UI. It changes nothing by itself.",
			inputSchema: z.object({
				request: z
					.string()
					.max(CUSTOMIZE_REQUEST_LIMIT * 2)
					.describe(
						"The change the user wants to ytimesy, in their own words (one or two sentences).",
					),
			}),
			execute: async ({ request }) => {
				const text = customizeRequest(request);
				if (!text) throw new Error("Pass the change the user asked for.");
				return { shown: true, request: text };
			},
			toModelOutput: () => ({
				type: "text",
				value:
					"Shown: an Open Customize button with the request. Nothing has changed yet; do not edit files for this.",
			}),
		}),
	};
}
