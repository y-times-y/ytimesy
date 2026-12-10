import { readFileSync } from "node:fs";
import type { ToolSet } from "ai";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { AgentSessionRecord } from "../adapters/agent-sessions";
import {
	checkerWorkerTools,
	type SubagentToolContext,
	subagentTools,
} from "./subagent-tools";

/**
 * The subagent tools' descriptions and input schemas a frozen benchmark or
 * eval variant shows the model. The JSON under __snapshots__ was written
 * before the model choice (subagentModel) existed: it must stay byte for byte
 * the same while that flag is off.
 */
const parent = {
	id: "root",
	userId: "user",
	projectId: "project",
	parentSessionId: null,
	harness: "api",
	listedModelId: "anthropic/claude-sonnet-5.5",
	items: [],
} as unknown as AgentSessionRecord;

const base = {
	machines: {} as SubagentToolContext["machines"],
	parent,
	workspace: async () => {
		throw new Error("unused");
	},
	signal: new AbortController().signal,
} satisfies SubagentToolContext;

function describeTools(tools: ToolSet) {
	return Object.fromEntries(
		Object.entries(tools).map(([name, entry]) => [
			name,
			{
				description: entry.description,
				schema: z.toJSONSchema(entry.inputSchema as z.ZodType),
			},
		]),
	);
}

describe("frozen variants keep the subagent tools unchanged", () => {
	it("matches the committed snapshot", async () => {
		const shown = {
			builder: describeTools(subagentTools(base)),
			fusionLead: describeTools(subagentTools({ ...base, lead: "fusion" })),
			y: describeTools(subagentTools({ ...base, y: true })),
			checkerWorker: describeTools(
				checkerWorkerTools({ ...base, checkerMode: "pair" }),
			),
		};
		// Compared as data, so a formatter may reflow the file: every
		// description and schema is still the text written before the choice.
		const golden = JSON.parse(
			readFileSync(
				new URL(
					"./__snapshots__/subagent-tool-schemas.frozen.json",
					import.meta.url,
				),
				"utf8",
			),
		);
		expect(JSON.parse(JSON.stringify(shown))).toEqual(golden);
	});
});
