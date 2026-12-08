import { describe, expect, it } from "vitest";
import { THIS_COMPUTER_ID } from "#/domain/local-chat-reads";
import { isProjectYSquared } from "#/domain/project-y-mode";
import type { BoxPortOp } from "#/domain/turn-box-protocol";
import {
	Y_SQUARED_THREAD_TOOL,
	Y_SQUARED_THREADS_TOOL,
} from "#/domain/y-squared";
import { ySquaredTools } from "../services/y-squared-tools";
import {
	LOCAL_Y_SQUARED_UNAVAILABLE,
	type LocalThread,
	type LocalYSquaredSource,
	localProjectYMode,
	localYSquaredPort,
} from "./local-y-squared";
import { boxYSquaredToolDeps } from "./turn-box-ports";

const NOW = Date.parse("2026-12-07T20:00:00Z");
const threads: LocalThread[] = [
	{
		id: "t-cart",
		title: "Fix the cart total",
		state: "idle",
		createdAt: NOW - 3 * 3_600_000,
		updatedAt: NOW - 3_600_000,
		lastRequest: "the cart total is wrong with a coupon",
		lastReply: "Fixed: the coupon is applied before tax now.",
		modelId: "local/codex/gpt-6.2-sol",
		itemCount: 6,
	},
	{
		id: "t-docs",
		title: "Write the README",
		state: "running",
		createdAt: NOW - 600_000,
		updatedAt: NOW - 60_000,
		lastRequest: "document the setup",
		lastReply: null,
	},
];

const source: LocalYSquaredSource = {
	projectId: "local-0123456789abcdef",
	projectName: "shop-app",
	y2ChatId: "11111111-1111-4111-8111-111111111111",
	threads: () => threads,
	thread: (id) => threads.find((thread) => thread.id === id) ?? null,
};

/** The Y² tools, on the port exactly as a turn on this computer reaches it. */
function tools() {
	const port = localYSquaredPort(source, "user-1");
	const call = async <T>(_op: BoxPortOp, args: unknown) => {
		const { dep, args: depArgs } = args as {
			dep: Parameters<typeof port>[0];
			args: unknown[];
		};
		return (await port(dep, depArgs)) as T;
	};
	return ySquaredTools({
		userId: "user-1",
		projectId: source.projectId,
		selfId: source.y2ChatId,
		onComputer: true,
		deps: { ...boxYSquaredToolDeps(call), now: () => NOW },
	});
}

const run = async (name: string, input: unknown) => {
	const tool = tools()[name] as {
		execute: (input: unknown, options: unknown) => Promise<unknown>;
	};
	return tool.execute(input, { toolCallId: "t", messages: [] });
};

describe("the computer Y2 of a local project", () => {
	it("is the project's computer Y2 for its own chat only", () => {
		const mode = localProjectYMode(source);
		expect(isProjectYSquared(mode, source.y2ChatId)).toBe(true);
		expect(isProjectYSquared(mode, "t-cart")).toBe(false);
		expect(mode.ySquaredId).toBeNull();
		expect(mode.computers).toEqual([
			{ id: source.y2ChatId, deviceId: THIS_COMPUTER_ID },
		]);
	});

	it("lists the project's threads from the store through its threads tool", async () => {
		const out = String(await run(Y_SQUARED_THREADS_TOOL, {}));
		expect(out).toContain("Fix the cart total");
		expect(out).toContain("Write the README");
		expect(out).not.toContain("shop-app");
	});

	it("reads one thread's request and final reply through its thread tool", async () => {
		const out = String(await run(Y_SQUARED_THREAD_TOOL, { id: "t-cart" }));
		expect(out).toContain("Fix the cart total");
		expect(out).toContain("the cart total is wrong with a coupon");
		expect(out).toContain("Fixed: the coupon is applied before tax now.");
	});

	it("says there is no such thread for an id that is not the project's", async () => {
		expect(String(await run(Y_SQUARED_THREAD_TOOL, { id: "nope" }))).toContain(
			"No such thread",
		);
		expect(
			String(await run(Y_SQUARED_THREAD_TOOL, { id: source.y2ChatId })),
		).toContain("No such thread");
	});

	it("answers the reads the tools make without any server", async () => {
		const port = localYSquaredPort(source, "user-1");
		expect(await port("place", ["user-1", "t-cart"])).toEqual({
			place: "device",
			deviceId: THIS_COMPUTER_ID,
		});
		expect(await port("isYSquared", ["user-1", source.y2ChatId])).toBe(true);
		expect(await port("isYSquared", ["user-1", "t-cart"])).toBe(false);
		// The wire call carries the user and the ids (the box never names the computer).
		expect(await port("deviceChats", ["user-1", ["t-cart", "x"]])).toEqual([
			"t-cart",
		]);
		expect(await port("models", ["user-1", source.projectId])).toEqual({
			enabled: false,
			failover: false,
			models: [],
		});
		const extras = (await port("threadExtras", [
			"user-1",
			source.projectId,
			["t-cart", "x"],
		])) as { id: string; itemCount: number; modelId: string | null }[];
		expect(extras).toHaveLength(1);
		expect(extras[0]).toMatchObject({
			id: "t-cart",
			itemCount: 6,
			modelId: "local/codex/gpt-6.2-sol",
		});
	});

	it("refuses what needs the computer's own send path, with a line the Y2 can tell the person", async () => {
		const port = localYSquaredPort(source, "user-1");
		for (const dep of ["send", "stop", "archive", "crewSchedule"] as const)
			await expect(port(dep, [])).rejects.toThrow(LOCAL_Y_SQUARED_UNAVAILABLE);
	});

	it("never names a thread of another project", async () => {
		const port = localYSquaredPort(source, "user-1");
		await expect(port("outcome", ["user-1", "other"])).rejects.toThrow();
		expect(await port("metadata", ["user-1", "other"])).toBeNull();
	});
});
