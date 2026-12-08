import { z } from "zod";
import { browserAssertion } from "./browser-inspection";

/**
 * Inputs the cloud machine's browser tools and this computer's built-in
 * browser share (api-agent-browser-tools.ts, local-browser-tools.ts), so the
 * model sees one shape wherever the chat runs.
 */
export const browserOpenInput = z.object({ url: z.url().max(2048) });
export const browserScreenshotInput = z.object({});
export const browserInspectInput = z.object({
	url: z.url().max(2048),
	assertions: z.array(browserAssertion).max(20).default([]),
	observeMilliseconds: z.number().int().min(0).max(10000).default(0),
});
