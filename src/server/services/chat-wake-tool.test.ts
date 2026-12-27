import { spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { startedBackgroundRecord } from "#/domain/background-command";
import { WAKE_COMMAND_ALLOWED, WAKE_TOOL } from "#/domain/chat-wake";
import { SessionItemId } from "#/domain/ids";
import type { SessionItem } from "#/domain/session-item";
import { chatWakeTools, commandUntil } from "./chat-wake-tool";

const options = { toolCallId: "call", messages: [] } as never;
const commandId = "3f0c1f5e-0000-4000-8000-000000000001";

function harness(items: readonly SessionItem[] = [], helper = false) {
	const answer = vi.fn(
		async (asked: { command?: unknown }): Promise<string> =>
			asked.command ? WAKE_COMMAND_ALLOWED : "Created.",
	);
	const execute = vi.fn(async () => ({ id: commandId, status: "running" }));
	const stop = vi.fn(async () => ({}));
	const tools = chatWakeTools({
		answer,
		items: () => items,
		helper,
		commandTools: {
			execute_command: { execute } as never,
			stop_command: { execute: stop } as never,
		},
	});
	const run = (input: unknown) =>
		tools[WAKE_TOOL]?.execute?.(input as never, options) as Promise<unknown>;
	return { answer, execute, stop, run };
}
const waiting = (id: string, startedAt = Date.now()): SessionItem =>
	({
		kind: "dynamicToolCall",
		id: SessionItemId(id),
		background: { id, label: "the tests", startedAt, wake: true },
	}) as never;

it("passes a time, a GitHub event and a webhook on as they are", async () => {
	const { run, answer, execute } = harness();
	const input = {
		action: "create",
		reason: "the tests",
		webhook: { source: "CI" },
	};
	expect(await run(input)).toBe("Created.");
	expect(answer).toHaveBeenCalledWith(input);
	expect(execute).not.toHaveBeenCalled();
});

it("starts a command in the background under the reason, and its card is a wake", async () => {
	const { run, execute } = harness();
	const result = await run({
		action: "create",
		reason: "Waiting for the tests",
		note: "Merge.",
		command: { command: "pnpm test" },
	});
	expect(execute).toHaveBeenCalledWith(
		expect.objectContaining({
			command: "pnpm test",
			background: { label: "the tests" },
		}),
		options,
	);
	expect(startedBackgroundRecord(result, 5)).toEqual({
		id: commandId,
		label: "the tests",
		startedAt: 5,
		wake: true,
	});
	expect(JSON.stringify(result)).toContain("NOTHING_TO_REPORT");
});

it("lists and stops the commands it waits for beside the stored wakes", async () => {
	const { run, stop, answer } = harness([waiting(commandId)]);
	expect(await run({ action: "list" })).toContain(commandId);
	await run({ action: "cancel", id: commandId });
	expect(stop).toHaveBeenCalledWith({ id: commandId }, options);
	expect(answer).toHaveBeenCalledTimes(1);
});

it("does not let commands wake a chat without end", async () => {
	const day = Array.from({ length: 48 }, (_, n) => {
		const item = waiting(`c${n}`) as { background: object };
		return {
			...item,
			background: { ...item.background, exitCode: 0 },
		} as never;
	});
	const { run, execute } = harness(day);
	expect(
		await run({
			action: "create",
			reason: "x",
			command: { command: "true" },
		}),
	).toMatch(/48/);
	expect(execute).not.toHaveBeenCalled();
});

it("says so when the command could not start", async () => {
	const { run, execute } = harness();
	execute.mockResolvedValueOnce({ id: commandId, status: 1 } as never);
	expect(
		startedBackgroundRecord(
			await run({
				action: "create",
				reason: "x",
				command: { command: "true" },
			}),
			5,
		),
	).toBeNull();
});

describe("waiting for an output line", () => {
	const run = (command: string, until: string) =>
		// Its own process group, as the machine's runner starts it: the end stops the group.
		spawnSync(
			"python3",
			[
				"-c",
				"import os,sys; os.setsid(); os.execvp('bash',['bash','-c',sys.argv[1]])",
				commandUntil(command, until),
			],
			{ encoding: "utf8", timeout: 20_000 },
		);
	it("ends at the first matching line and stops the command", () => {
		const started = Date.now();
		const result = run(
			"echo starting; echo 'ready on 3000'; sleep 60",
			"ready on \\d+",
		);
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("ready on 3000");
		expect(Date.now() - started).toBeLessThan(10_000);
	});
	it("keeps the command's own end when nothing matched", () => {
		const result = run("echo it\\'s over; exit 3", "ready");
		expect(result.status).toBe(3);
		expect(result.stdout).toContain("no line matched");
	});
	it("takes a pattern that is no regular expression as plain text", () => {
		expect(run("echo 'done (1'; sleep 60", "done (1").status).toBe(0);
	});
});

it("starts no command where the chat and its helpers already wait for enough", async () => {
	const { run, answer, execute } = harness();
	answer.mockResolvedValueOnce("Not created. Enough.");
	const input = {
		action: "create",
		reason: "the tests",
		command: { command: "pnpm test" },
	};
	expect(await run(input)).toBe("Not created. Enough.");
	expect(execute).not.toHaveBeenCalled();
});

it("tells a helper that its lead gets the outcome, never to answer the person quietly", async () => {
	const input = {
		action: "create",
		reason: "the tests",
		command: { command: "pnpm test" },
	};
	const own = JSON.stringify(await harness().run(input));
	const helper = JSON.stringify(await harness([], true).run(input));
	expect(own).toContain("the person");
	expect(helper).not.toContain("the person");
	expect(helper).toContain("your lead gets your report after that");
});
