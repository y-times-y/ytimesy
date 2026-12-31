import { expect, it, vi } from "vitest";
import type { MachineChange } from "#/domain/machine-size";
import { answerOwnMachine } from "./own-machine";

const LEAD = "lead";
const session = (id: string, over: object = {}) => ({
	id,
	parentSessionId: LEAD,
	agentRole: "writer",
	taskPlacement: "fresh",
	agentFork: null,
	providerRef: `vm-${id}`,
	turnStatus: "running",
	createdAt: "2026-12-31T00:00:00Z",
	updatedAt: "2026-12-31T00:00:00Z",
	...over,
});
const lead = session(LEAD, {
	parentSessionId: null,
	agentRole: null,
	taskPlacement: null,
});

function world(
	change: MachineChange,
	sessions: object[] = [],
	place = "cloud",
) {
	const growMachine = vi.fn(async () => change);
	const all = [lead, ...sessions] as { id: string }[];
	return {
		growMachine,
		ask: (sessionId: string, size: "medium" | "large", agent?: string) =>
			answerOwnMachine(
				{
					machines: () => ({ growMachine }) as never,
					userId: "u",
					sessionId,
					request: { size, ...(agent ? { agent } : {}) },
				},
				{
					session: async (_u, id) =>
						(all.find((entry) => entry.id === id) ?? null) as never,
					child: async (_u, _parent, label) =>
						(all.find((entry) => entry.id === label) ?? null) as never,
					placeOf: async () => ({ place }),
				},
			),
	};
}
const grown = { kind: "grown", fromGiB: 8, memoryGiB: 16 } as const;

it("grows the asking agent's own machine and says to rerun what was killed", async () => {
	const w = world(grown);
	const answer = await w.ask(LEAD, "large");
	expect(answer).toMatchObject({ changed: true, fromGiB: 8, toGiB: 16 });
	expect(answer).not.toHaveProperty("agent");
	expect(JSON.stringify(answer)).toContain("again");
	expect(w.growMachine).toHaveBeenCalledWith("vm-lead", "large", "u");
});

it.each([
	["a reader", { agentRole: "researcher", taskPlacement: "shared" }],
	[
		"a writer in its own folder there",
		{
			taskPlacement: "shared",
			agentFork: { vmId: "vm-lead", worktree: "/w" },
		},
	],
])(
	"%s that shares the lead's machine grows that one, by the lead's current id",
	async (_who, over) => {
		const w = world(grown, [
			session("h", { ...over, providerRef: "vm-stale" }),
		]);
		await w.ask("h", "large");
		expect(w.growMachine).toHaveBeenCalledWith("vm-lead", "large", "u");
	},
);

it("a subagent with a machine of its own grows its own", async () => {
	const w = world(grown, [session("h")]);
	await w.ask("h", "large");
	expect(w.growMachine).toHaveBeenCalledWith("vm-h", "large", "u");
});

it("the lead decides for a subagent; the answer names it only when the machine is not shared", async () => {
	const own = world(grown, [session("2")]);
	expect(await own.ask(LEAD, "large", "2")).toMatchObject({ agent: "2" });
	expect(own.growMachine).toHaveBeenCalledWith("vm-2", "large", "u");
	const shared = world(grown, [
		session("2", { agentRole: "checker", taskPlacement: "shared" }),
	]);
	expect(await shared.ask(LEAD, "large", "2")).not.toHaveProperty("agent");
	expect(shared.growMachine).toHaveBeenCalledWith("vm-lead", "large", "u");
});

it("names nobody else's subagent", async () => {
	const w = world(grown);
	expect(await w.ask(LEAD, "large", "9")).toMatchObject({ changed: false });
	expect(w.growMachine).not.toHaveBeenCalled();
});

it.each<[MachineChange, string]>([
	[{ kind: "same", memoryGiB: 16 }, "already has 16 GB"],
	[{ kind: "cannot-shrink", memoryGiB: 16 }, "already has 16 GB"],
	[{ kind: "fixed-size" }, "size is fixed"],
	[{ kind: "refused", reason: "a limit" }, "a limit"],
	[{ kind: "unconfirmed" }, "not confirmed"],
])("says plainly what it is when nothing grew: %o", async (change, said) => {
	const answer = await world(change).ask(LEAD, "large");
	expect(answer.changed).toBe(false);
	expect(JSON.stringify(answer)).toContain(said);
});

it("a thread on a person's computer has a fixed size", async () => {
	const w = world(grown, [], "device");
	expect(JSON.stringify(await w.ask(LEAD, "large"))).toContain("fixed");
	expect(w.growMachine).not.toHaveBeenCalled();
});
