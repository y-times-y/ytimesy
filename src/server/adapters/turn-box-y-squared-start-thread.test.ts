import { describe, expect, it, vi } from "vitest";
import { computerThreadChoices } from "#/domain/y-squared-local";
import { ySquaredTools } from "../services/y-squared-tools";

vi.mock("./database", () => ({
	database: () => {
		throw new Error("no database in this test");
	},
}));

import { boxYSquaredToolDeps } from "../jobs/turn-box-ports";
import type { ApiTurn } from "./api-turns";
import { ySquaredPort } from "./turn-box-y-squared-port";

// The computer Y²'s start_thread, end to end through the box deps and the edge port.
const Y2 = "11111111-1111-4111-8111-111111111111";
const FOLDER = "/Users/a/app";
const CLAUDE_HAIKU = "local/claude-code/claude-haiku-5-5";

function chain(
	options: {
		folder?: string | null;
		machines?: boolean;
		place?: "device" | "cloud";
	} = {},
) {
	const folder = options.folder === undefined ? FOLDER : options.folder;
	const sent: {
		machines: unknown;
		scope: Record<string, unknown>;
		input: Record<string, unknown>;
	}[] = [];
	const chats: Record<string, Record<string, unknown>> = {
		[Y2]: {
			id: Y2,
			projectId: "p1",
			parentSessionId: null,
			harness: "api",
			listedModelId: "local/openai/gpt-6",
		},
	};
	const choices = computerThreadChoices(
		{
			providers: ["openai", "claude-code"],
			folders: [{ path: FOLDER }],
		} as never,
		true,
	);
	const run = {
		crew: () => null,
		metadata: async (_u: string, id: string) => chats[id] ?? null,
		models: async () => choices,
		send: async (machines: unknown, scope: never, input: never) => {
			sent.push({ machines, scope, input });
			return { turnStatus: "running", sessionId: "new-thread" };
		},
	} as never;
	const turn = { id: "t1", user_id: "u1", session_id: Y2 } as ApiTurn;
	const call = async (op: string, args: { dep: never; args: unknown[] }) => {
		expect(op).toBe("ySquared");
		return ySquaredPort(turn, args.dep, JSON.parse(JSON.stringify(args.args)), {
			run,
			// The development edge has no cloud machines (scripts/desktop-dev.ts).
			...(options.machines === false ? {} : { machines: () => ({}) as never }),
			owner: (async (_u: string, id: string) => chats[id] ?? null) as never,
			placement: (async () => ({
				place: "device",
				deviceId: "d1",
				folder,
			})) as never,
			yMode: (async () => ({
				enabled: true,
				ySquaredId: "cloud-y2",
				computers: [{ id: Y2, deviceId: "d1" }],
			})) as never,
		});
	};
	const deps = boxYSquaredToolDeps(call as never);
	const tools = ySquaredTools({
		userId: "u1",
		projectId: "p1",
		selfId: Y2,
		machines: {} as never,
		modelId: "local/openai/gpt-6",
		harnessId: "api",
		onComputer: true,
		deps,
	});
	const start = (input: Record<string, unknown>) =>
		(
			tools.start_thread as unknown as {
				execute: (input: unknown, options: unknown) => Promise<string>;
			}
		).execute(input, { toolCallId: "c", messages: [] });
	return { sent, start };
}

describe("a computer Y² starts a thread through the box and the edge port", () => {
	it("starts a thread on a Claude Code model of the computer", async () => {
		const { sent, start } = chain();
		const answer = await start({
			title: "Name",
			brief: "Reply with just the name Het",
			model: "Claude Haiku 5.5",
		});
		expect(answer).toMatch(/^Started/);
		expect(sent[0]?.input).toMatchObject({
			modelId: CLAUDE_HAIKU,
			localPlace: { deviceId: "d1", folder: FOLDER },
		});
	});

	it("ignores a machine size: a thread on this computer has none", async () => {
		const { sent, start } = chain();
		const answer = await start({
			title: "Name",
			brief: "Reply with just the name Het",
			model: "Claude Haiku 5.5",
			machine: "small",
		});
		expect(answer).toMatch(/^Started/);
		expect(answer).not.toMatch(/small/);
		expect(sent[0]?.scope).not.toHaveProperty("machineSize");
	});

	it("starts a thread on the computer when the edge has no cloud machines (the development edge)", async () => {
		const { sent, start } = chain({ machines: false });
		const answer = await start({
			title: "Name",
			brief: "Reply with just the name Het",
			model: "Claude Haiku 5.5",
		});
		expect(answer).toMatch(/^Started/);
		// Nothing of a local send may reach for a cloud machine.
		const machines = sent[0]?.machines as unknown as { start: () => void };
		expect(() => machines.start()).toThrow(/no cloud machine/);
	});

	it("says which check refused, never only the port's name", async () => {
		const { start } = chain({ folder: null });
		const answer = await start({
			title: "Name",
			brief: "Reply with just the name Het",
			model: "Claude Haiku 5.5",
		});
		expect(answer).toMatch(/folder/i);
	});
});
