import { expect, it, vi } from "vitest";
import { changeMachineTools } from "./own-machine-tool";

const run = (tools: ReturnType<typeof changeMachineTools>, input: object) =>
	tools.change_machine?.execute?.(input as never, {
		toolCallId: "c1",
		messages: [],
		context: {},
	});

it("asks where the machine is kept, and answers what it said", async () => {
	const answer = {
		changed: true,
		fromGiB: 8,
		toGiB: 16,
		next: "Rerun.",
	} as const;
	const ask = vi.fn(async () => answer);
	expect(
		await run(
			changeMachineTools({ leads: true, answer: ask, look: async () => null }),
			{
				size: "large",
			},
		),
	).toEqual(answer);
	expect(ask).toHaveBeenCalledWith({ size: "large" });
});

it("claims nothing when the answer never came", async () => {
	const tools = changeMachineTools({
		leads: false,
		look: async () => null,
		answer: async () => {
			throw new Error("timeout");
		},
	});
	const answer = await run(tools, { size: "large" });
	expect(answer).toMatchObject({ changed: false });
	expect(JSON.stringify(answer)).toContain("not confirmed");
});

it("only an agent that has subagents is offered to choose for one, and the text stays short", () => {
	const schema = (leads: boolean) =>
		changeMachineTools({ leads, answer: vi.fn(), look: vi.fn() })
			.change_machine as unknown as {
			description: string;
			inputSchema: { shape: object };
		};
	expect(Object.keys(schema(true).inputSchema.shape)).toEqual([
		"size",
		"agent",
	]);
	expect(Object.keys(schema(false).inputSchema.shape)).toEqual(["size"]);
	expect(schema(true).description.length / 4).toBeLessThan(130);
});

it("without a size it only looks, and a growth is answered with what is in use now", async () => {
	const ask = vi.fn(
		async () =>
			({ changed: true, fromGiB: 8, toGiB: 16, next: "Rerun." }) as const,
	);
	const look = vi.fn(
		async (_grownTo?: { cpu: number; memoryGiB: number }) =>
			"4 CPUs, 16 GB memory with 2.8 GB in use now",
	);
	const tools = changeMachineTools({
		leads: true,
		answer: ask,
		look,
	});
	expect(await run(tools, {})).toMatchObject({
		changed: false,
		now: expect.stringContaining("in use now"),
	});
	expect(ask).not.toHaveBeenCalled();
	expect(await run(tools, { size: "large" })).toMatchObject({
		changed: true,
		now: expect.stringContaining("in use now"),
	});
	// The machine can take a moment to show what it was given.
	expect(look.mock.calls).toEqual([[], [{ cpu: 4, memoryGiB: 16 }]]);
});
