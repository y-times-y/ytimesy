import { type ToolSet, tool } from "ai";
import { z } from "zod";
import { LEAN_SHAPE_TOOLS } from "#/domain/harness-model-profile";
import type { LeanEngine } from "../lean-engine";
import { imageOutput, pathArgument, readForModel, textOutput } from "./common";
import { coreTools } from "./core";

/** The core shape's bash alone, and what a shell cannot do: show the model an image. */
export function bashTools(engine: LeanEngine): ToolSet {
	const names = LEAN_SHAPE_TOOLS.bash;
	return {
		[names.command]: coreTools(engine)[names.command],
		[names.image]: tool({
			description: "Show a jpg, png, gif or webp image as the image itself.",
			inputSchema: z.object({
				path: pathArgument(
					"Image to show, relative to the repository root or absolute",
				),
			}),
			execute: async ({ path }) => {
				const shown = await readForModel(engine, "core", path, 1, 1);
				if (typeof shown === "string")
					throw new Error(
						`${path} is not an image. Read it with ${names.command}.`,
					);
				return shown;
			},
			toModelOutput: ({ output }) => imageOutput(output) ?? textOutput(output),
		}),
	} as ToolSet;
}
