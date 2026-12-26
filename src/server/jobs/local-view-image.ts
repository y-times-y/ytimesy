import fs from "node:fs/promises";
import path from "node:path";
import { detectMediaType } from "@ai-sdk/provider-utils";
import { type ToolSet, tool } from "ai";
import { z } from "zod";
import { imageOutput, textOutput } from "../services/lean-shapes/common";

/**
 * `view_image` for a Claude Code chat on this computer, whose file tools are
 * off: the one thing Bash cannot do. It opens any path, as the chat's Bash can.
 */

/** The model API takes 5 MB of base64. */
export const VIEW_IMAGE_LIMIT = 3_700_000;
const TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

export function localViewImageTools(input: {
	readonly cwd: string;
	readonly home: string;
}): ToolSet {
	return {
		view_image: tool({
			description: "Show a jpg, png, gif or webp image as the image itself.",
			inputSchema: z.object({
				path: z
					.string()
					.min(1)
					.max(4096)
					.describe(
						"Image to show, relative to the repository root or absolute",
					),
			}),
			execute: async ({ path: asked }) => {
				const file = path.resolve(
					input.cwd,
					asked.replace(/^~(?=[/\\]|$)/, () => input.home),
				);
				const info = await fs.stat(file).catch(() => null);
				if (!info) throw new Error(`There is no file at ${asked}.`);
				if (!info.isFile()) throw new Error(`${asked} is not a file.`);
				if (info.size > VIEW_IMAGE_LIMIT)
					throw new Error(
						`${asked} is over ${VIEW_IMAGE_LIMIT / 1e6} MB. Make a smaller copy and view that.`,
					);
				const data = await fs.readFile(file);
				const image = detectMediaType({ data, topLevelType: "image" });
				if (!image || !TYPES.includes(image))
					throw new Error(
						`${asked} is not a PNG, JPEG, GIF or WebP image. Read it with Bash.`,
					);
				return { path: asked, image, base64: data.toString("base64") };
			},
			toModelOutput: ({ output }) => imageOutput(output) ?? textOutput(output),
		}),
	};
}
