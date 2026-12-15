import { describe, expect, it } from "vitest";
import type { ComputerAnswer } from "../../../../src/domain/local-computer.ts";
import {
	type ComputerToMain,
	type ComputerToWorker,
	handleWorkerComputerMessage,
	isComputerToMain,
	isComputerToWorker,
	workerComputerLink,
} from "./link.ts";
import type { ComputerService } from "./service.ts";

function wire(answer: (message: ComputerToMain) => ComputerAnswer | null) {
	const started: { chatId: string; turnId: string; origin: string }[] = [];
	const ended: string[] = [];
	let toWorker: (message: ComputerToWorker) => void = () => undefined;
	const service = {
		beginTurn: (chatId: string, turnId: string, origin: string) =>
			started.push({ chatId, turnId, origin }),
		endTurn: (_chat: string, turnId: string) => ended.push(turnId),
		call: async (chatId: string, turnId: string, call: unknown) =>
			answer({
				type: "computer-call",
				id: 0,
				chatId,
				turnId,
				call,
			} as ComputerToMain) ?? { ok: false as const, error: "none" },
	} as unknown as ComputerService;
	const link = workerComputerLink({
		post: (message) =>
			handleWorkerComputerMessage(service, message, (reply) => toWorker(reply)),
		onAnswer: (listener) => {
			toWorker = listener;
		},
		timeoutMs: 200,
	});
	return {
		link,
		started,
		ended,
		toWorker: (m: ComputerToWorker) => toWorker(m),
	};
}

describe("computer link switch", () => {
	it("offers nothing until the app says the person turned it on, and stops again when they turn it off", () => {
		const { link, toWorker } = wire(() => null);
		expect(link.enabled?.()).toBe(false);
		toWorker({ type: "computer-enabled", enabled: true });
		expect(link.enabled?.()).toBe(true);
		toWorker({ type: "computer-enabled", enabled: false });
		expect(link.enabled?.()).toBe(false);
	});
});

describe("computer link", () => {
	it("starts a turn with its origin, answers calls, and ends it", async () => {
		const { link, started, ended } = wire(() => ({ ok: true, result: 7 }));
		const turn = link.turn("c1", "t1", "window");
		expect(started).toEqual([{ chatId: "c1", turnId: "t1", origin: "window" }]);
		expect(await turn.call({ tool: "computer_list_apps", args: {} })).toBe(7);
		turn.end();
		expect(ended).toEqual(["t1"]);
		await expect(
			turn.call({ tool: "computer_list_apps", args: {} }),
		).rejects.toThrow("turn is over");
	});

	it("turns a refusal into an Error with the main process's reason", async () => {
		const { link } = wire(() => ({
			ok: false,
			error: "Notes is not allowed.",
		}));
		const turn = link.turn("c1", "t1", "remote");
		await expect(
			turn.call({ tool: "computer_list_apps", args: {} }),
		).rejects.toThrow("Notes is not allowed.");
	});

	it("treats an unknown origin as the strictest one", () => {
		const started: string[] = [];
		handleWorkerComputerMessage(
			{
				beginTurn: (_c: string, _t: string, origin: string) =>
					started.push(origin),
			} as unknown as ComputerService,
			{
				type: "computer-turn",
				state: "start",
				chatId: "c1",
				turnId: "t1",
				origin: "admin" as never,
			},
			() => undefined,
		);
		expect(started).toEqual(["remote"]);
	});

	it("refuses a message with no chat or turn id, and knows its own messages", () => {
		const replies: ComputerToWorker[] = [];
		handleWorkerComputerMessage(
			{} as ComputerService,
			{
				type: "computer-call",
				id: 3,
				chatId: "",
				turnId: "t",
				call: { tool: "computer_list_apps", args: {} },
			},
			(reply) => replies.push(reply),
		);
		expect((replies[0] as { answer?: unknown } | undefined)?.answer).toEqual({
			ok: false,
			error: "Unknown computer request.",
		});
		expect(isComputerToMain({ type: "computer-call" })).toBe(true);
		expect(isComputerToMain({ type: "browser-call" })).toBe(false);
	});
});

describe("isComputerToWorker (what the runner worker lets through)", () => {
	it("passes the answer and the switch message, nothing else", () => {
		expect(
			isComputerToWorker({ type: "computer-enabled", enabled: true }),
		).toBe(true);
		expect(
			isComputerToWorker({
				type: "computer-answer",
				id: 1,
				answer: { ok: true, value: null },
			}),
		).toBe(true);
		expect(isComputerToWorker({ type: "browser-answer" })).toBe(false);
		expect(isComputerToWorker(null)).toBe(false);
	});
	it("knows whether this app has computer use at all, from the app's first message", () => {
		const { link, toWorker } = wire(() => null);
		expect(link.available?.()).toBe(false);
		toWorker({ type: "computer-enabled", enabled: false, available: true });
		expect(link.available?.()).toBe(true);
		// A later switch change that does not say keeps it.
		toWorker({ type: "computer-enabled", enabled: true });
		expect(link.available?.()).toBe(true);
	});
});
