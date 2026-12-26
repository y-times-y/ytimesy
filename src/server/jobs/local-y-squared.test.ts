import { describe, expect, it } from "vitest";
import { THIS_COMPUTER_ID } from "#/domain/local-chat-reads";
import { isProjectYSquared } from "#/domain/project-y-mode";
import type { BoxPortOp } from "#/domain/turn-box-protocol";
import {
	Y_SQUARED_MESSAGE_THREAD_TOOL,
	Y_SQUARED_RETRY_THREAD_TOOL,
	Y_SQUARED_START_THREAD_TOOL,
	Y_SQUARED_STOP_THREAD_TOOL,
	Y_SQUARED_THREAD_TOOL,
	Y_SQUARED_THREADS_TOOL,
} from "#/domain/y-squared";
import { computerThreadChoices } from "#/domain/y-squared-local";
import { Y_SQUARED_LIST_MODELS_TOOL } from "#/domain/y-squared-models";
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
});

// The owner's bug (2026-12-14): a project's Super agent on this computer, on
// the Claude Code login, listed no models ("No model is connected for this
// person") and could not retry a failed thread ("Threads cannot be run here").
describe("the computer Y2 of a local project runs threads on the computer's models", () => {
	const failed: LocalThread = {
		id: "t-deploy",
		title: "Deploy the preview",
		state: "failed",
		createdAt: NOW - 600_000,
		updatedAt: NOW - 60_000,
		modelId: "local/claude-code/claude-sonnet-5-5",
	};
	type Sent = { chatId: string | null; text: string; modelId: string };
	const sending = (
		models: ReturnType<NonNullable<LocalYSquaredSource["models"]>>,
	) => {
		const sent: Sent[] = [];
		const all = [...threads, failed];
		const withSend: LocalYSquaredSource = {
			...source,
			threads: () => all,
			thread: (id) => all.find((thread) => thread.id === id) ?? null,
			models: () => models,
			ownModelId: () => "local/claude-code/claude-sonnet-5-5",
			send: async (request) => {
				sent.push({
					chatId: request.chatId,
					text: request.text,
					modelId: request.modelId,
				});
				return { turnStatus: "running", sessionId: request.chatId ?? "new-1" };
			},
		};
		return { source: withSend, sent };
	};
	const claudeOnly = computerThreadChoices(
		{ providers: ["claude-code"], folders: [] },
		true,
		{ claudeCode: "signed-in" },
	);
	const toolsOf = (from: LocalYSquaredSource, modelId: string | null) => {
		const port = localYSquaredPort(from, "user-1");
		const call = async <T>(_op: BoxPortOp, args: unknown) => {
			const { dep, args: depArgs } = args as {
				dep: Parameters<typeof port>[0];
				args: unknown[];
			};
			return (await port(dep, depArgs)) as T;
		};
		// As device-claude-y-squared.ts builds them for a local-only turn.
		return ySquaredTools({
			userId: "user-1",
			projectId: from.projectId,
			selfId: from.y2ChatId,
			onComputer: true,
			modelId,
			harnessId: "api",
			deps: { ...boxYSquaredToolDeps(call), now: () => NOW },
		});
	};
	const runOn = async (
		from: LocalYSquaredSource,
		name: string,
		input: unknown,
		modelId: string | null = "local/claude-code/claude-sonnet-5-5",
	) => {
		const tool = toolsOf(from, modelId)[name] as {
			execute: (input: unknown, options: unknown) => Promise<unknown>;
		};
		return String(await tool.execute(input, { toolCallId: "t", messages: [] }));
	};

	it("lists the computer's own models (Claude Code login only)", async () => {
		const { source: from } = sending(claudeOnly);
		const out = await runOn(from, Y_SQUARED_LIST_MODELS_TOOL, {});
		expect(out).not.toMatch(/No model is connected/);
		expect(out).toContain("local/claude-code/");
		expect(out).toContain("Claude Code on this computer");
	});

	it("retries a failed thread on its own route, through the computer's send path", async () => {
		const { source: from, sent } = sending(claudeOnly);
		const out = await runOn(from, Y_SQUARED_RETRY_THREAD_TOOL, {
			id: "t-deploy",
		});
		expect(out).not.toMatch(/cannot be run here/);
		expect(out).toContain('Retrying "Deploy the preview"');
		expect(sent).toEqual([
			{
				chatId: "t-deploy",
				text: expect.stringContaining("Your last turn failed"),
				modelId: "local/claude-code/claude-sonnet-5-5",
			},
		]);
	});

	it("retries even when no workspace machines were handed to the tools (the port runs it)", async () => {
		const { source: from, sent } = sending(claudeOnly);
		const out = await runOn(
			from,
			Y_SQUARED_RETRY_THREAD_TOOL,
			{ id: "t-deploy" },
			null,
		);
		expect(out).toContain("Retrying");
		expect(sent).toHaveLength(1);
	});

	it("starts a new thread on a model of the computer", async () => {
		const { source: from, sent } = sending(claudeOnly);
		const model = claudeOnly.models[0]?.id as string;
		const out = await runOn(from, Y_SQUARED_START_THREAD_TOOL, {
			title: "Add a footer",
			brief: "Add a footer with the year",
			model,
		});
		expect(out).toContain('Started "Add a footer"');
		expect(sent).toEqual([
			{
				chatId: null,
				text: "Add a footer\n\nAdd a footer with the year",
				modelId: model,
			},
		]);
	});

	it("messages a thread of the project", async () => {
		const { source: from, sent } = sending(claudeOnly);
		const out = await runOn(from, Y_SQUARED_MESSAGE_THREAD_TOOL, {
			id: "t-deploy",
			text: "Use the staging bucket",
			mode: "queue",
			addsNewInformation: true,
		});
		expect(out).not.toMatch(/cannot be run here/);
		expect(sent[0]).toMatchObject({
			chatId: "t-deploy",
			modelId: "local/claude-code/claude-sonnet-5-5",
		});
	});

	it("steers a working thread through the port, queue stays queue, and with an app that cannot stop one interrupt is refused with nothing sent", async () => {
		const asked: { released?: boolean }[] = [];
		const { source: from } = sending(claudeOnly);
		const working: LocalYSquaredSource = {
			...from,
			thread: (id) => {
				const thread = from.thread(id);
				return thread ? { ...thread, state: "running" } : null;
			},
			send: async (request) => {
				asked.push(request as { released?: boolean });
				const { released } = request as { released?: boolean };
				return {
					turnStatus: released ? "running" : "queued",
					sessionId: request.chatId,
					delivery: released ? "steered" : "queued",
				} as never;
			},
		};
		const say = (mode: string) =>
			runOn(working, Y_SQUARED_MESSAGE_THREAD_TOOL, {
				id: "t-deploy",
				text: `Use the staging bucket (${mode})`,
				mode,
				addsNewInformation: true,
			});
		expect(await say("steer")).toMatch(/^STEERED/);
		expect(asked[0]).toMatchObject({ released: true });
		expect(await say("queue")).toMatch(/^QUEUED \(not steered\)/);
		expect(asked[1]).not.toHaveProperty("released");
		await expect(say("interrupt")).rejects.toThrow(
			/cannot start, message or stop/,
		);
		expect(asked).toHaveLength(2);
	});

	it("interrupts and stops a working thread: the turn ends first, then the message goes in", async () => {
		const did: string[] = [];
		let stopped: true | "not-here" = true;
		const { source: from } = sending(claudeOnly);
		const working: LocalYSquaredSource = {
			...from,
			thread: (id) => {
				const thread = from.thread(id);
				return thread ? { ...thread, state: "running" } : null;
			},
			stop: async (chatId) => {
				did.push(`stop ${chatId}`);
				return stopped;
			},
			send: async (request) => {
				did.push(`send ${request.text}`);
				return {
					turnStatus: "running",
					sessionId: request.chatId,
					delivery: "started",
				};
			},
		};
		const say = () =>
			runOn(working, Y_SQUARED_MESSAGE_THREAD_TOOL, {
				id: "t-deploy",
				text: "Wrong folder, start over",
				mode: "interrupt",
				addsNewInformation: true,
			});
		expect(await say()).toMatch(/^INTERRUPTED .*its new turn started/);
		expect(did).toEqual(["stop t-deploy", "send Wrong folder, start over"]);
		expect(
			await runOn(working, Y_SQUARED_STOP_THREAD_TOOL, { id: "t-deploy" }),
		).toMatch(/^Stopped/);

		// A turn this app does not run: nothing is claimed and nothing sent.
		stopped = "not-here";
		did.length = 0;
		await expect(say()).rejects.toThrow(/could not be stopped/);
		expect(did).toEqual(["stop t-deploy"]);
		// Another project's thread is not its to stop.
		await expect(
			localYSquaredPort(working, "user-1")("stop", [
				{ userId: "user-1", projectId: from.projectId, sessionId: "elsewhere" },
			]),
		).rejects.toThrow();
		expect(did).toHaveLength(1);
	});

	it("never starts a thread on a model the computer does not offer", async () => {
		const { source: from, sent } = sending(claudeOnly);
		const port = localYSquaredPort(from, "user-1");
		await expect(
			port("send", [
				{ userId: "user-1", projectId: from.projectId, createNew: true },
				{ text: "x", modelId: "local/codex/gpt-6.2-sol", idempotencyKey: "k" },
			]),
		).rejects.toThrow();
		expect(sent).toEqual([]);
	});

	it("with no login, list_models and retry name the real reason", async () => {
		const none = computerThreadChoices({ providers: [], folders: [] }, true, {
			claudeCode: "signed-out",
		});
		const { source: from } = sending(none);
		const list = await runOn(from, Y_SQUARED_LIST_MODELS_TOOL, {});
		expect(list).toMatch(/Claude Code .*signed out/i);
		const retry = await runOn(from, Y_SQUARED_RETRY_THREAD_TOOL, {
			id: "t-deploy",
		});
		expect(retry).toMatch(/signed out/i);
		expect(retry).not.toMatch(/cannot be run here/);
	});

	it("never names a thread of another project", async () => {
		const port = localYSquaredPort(source, "user-1");
		await expect(port("outcome", ["user-1", "other"])).rejects.toThrow();
		expect(await port("metadata", ["user-1", "other"])).toBeNull();
	});
});
