import { describe, expect, it } from "vitest";
import { applyApiProgress } from "./api-progress";
import type { DynamicToolCallItem, SessionItem } from "./session-item";
import { groupTimelineRows } from "./timeline-activity";
import { toolActivity } from "./tool-detail";
import { toolDetailView } from "./tool-detail-view";

const event = { id: "c1", name: "change_machine" };
const started = (input: object) =>
	applyApiProgress([], "t1", { type: "tool-call", ...event, input });
const call = (input: object, output?: unknown, failed = false) =>
	(output === undefined
		? started(input)
		: applyApiProgress(started(input), "t1", {
				type: "tool-result",
				...event,
				output,
				failed,
			})
	).at(-1) as DynamicToolCallItem;
const grown = {
	changed: true,
	fromGiB: 8,
	toGiB: 16,
	next: "Run again what was killed; everything else kept running.",
	now: "4 CPUs, 16 GB memory with 2.8 GB in use now, 16 GB disk with 9 GB free",
};

describe("an agent's machine in the thread", () => {
	it("is one tool row from start to end, never a second line beside it", () => {
		expect(toolActivity(call({ size: "large" }))).toEqual({
			verb: "Upgrading its machine",
			target: "16 GB",
			glyph: "memory",
		});
		const items = applyApiProgress(started({ size: "large" }), "t1", {
			type: "tool-result",
			...event,
			output: grown,
		});
		expect(items).toHaveLength(1);
		expect(toolActivity(items[0] as DynamicToolCallItem)).toEqual({
			verb: "Upgraded its machine",
			target: "8 GB → 16 GB",
			glyph: "memory",
		});
	});

	it("names the subagent whose own machine it is", () => {
		expect(toolActivity(call({ size: "medium", agent: "2" })).verb).toBe(
			"Upgrading subagent 2's machine",
		);
		expect(
			toolActivity(
				call({ size: "large", agent: "2" }, { ...grown, agent: "2" }),
			).verb,
		).toBe("Upgraded subagent 2's machine");
		// The subagent works on this agent's machine: that is the one that grew.
		expect(toolActivity(call({ size: "large", agent: "2" }, grown)).verb).toBe(
			"Upgraded its machine",
		);
	});

	it.each([
		[
			"The machine kept its size: your machine time is used up.",
			"your machine time is used up",
		],
		[
			"The machine already has 16 GB of memory.",
			"The machine already has 16 GB of memory",
		],
	])("says it kept its size, and why: %s", (reason, note) => {
		expect(
			toolActivity(call({ size: "large" }, { changed: false, reason })),
		).toEqual({ verb: "Kept its machine's size", note, glyph: "memory" });
	});

	it("claims neither when it is not confirmed, or the call failed", () => {
		for (const row of [
			toolActivity(
				call(
					{ size: "large" },
					{
						changed: false,
						reason:
							"It is not confirmed that the machine grew. `free -g` shows what it has now.",
					},
				),
			),
			toolActivity(call({ size: "large" }, "timeout", true)),
		])
			expect(row).toMatchObject({
				verb: "Tried to upgrade its machine",
				target: "16 GB",
			});
	});

	it("a look without a size shows what is in use", () => {
		expect(toolActivity(call({})).verb).toBe("Checking its machine");
		expect(toolActivity(call({}, { changed: false, now: grown.now }))).toEqual({
			verb: "Checked its machine",
			target: "2.8 of 16 GB memory in use",
			glyph: "memory",
		});
	});

	it("opens to the call and its result in plain lines", () => {
		expect(toolDetailView(call({ size: "large", agent: "2" }, grown))).toEqual({
			kind: "call",
			call: "change_machine, size: large, agent: 2",
			lines: ["Memory: 8 GB → 16 GB", `Now: ${grown.now}`, grown.next],
		});
	});

	it("stays in view on its own among commands, and once the turn has folded", () => {
		const command = (id: string): SessionItem =>
			({
				kind: "dynamicToolCall",
				id,
				tool: "bash",
				input: JSON.stringify({ command: `pnpm test ${id}` }),
				status: "completed",
			}) as SessionItem;
		const answer = {
			kind: "agentMessage",
			id: "a",
			text: "Passes now.",
		} as SessionItem;
		const change = call({ size: "large" }, grown);
		const items = [command("1"), command("2"), change, command("3"), answer];
		const alone = (status: "running" | "completed") =>
			groupTimelineRows(items, status).filter(
				(row) => row.kind === "item" && row.item.id === change.id,
			);
		expect(alone("running")).toHaveLength(1);
		expect(alone("completed")).toHaveLength(1);
		const looked = call({}, { changed: false, now: grown.now });
		expect(
			groupTimelineRows([command("1"), looked, answer], "completed").map(
				(row) => row.kind,
			),
		).toEqual(["work", "item"]);
	});
});
