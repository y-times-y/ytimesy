import { describe, expect, it, vi } from "vitest";
import type { LocalComputerLink } from "#/domain/local-computer";
import { startComputerTurnForClaude } from "./local-computer-use";

function link(enabled?: () => boolean) {
	const end = vi.fn();
	const call = vi.fn(async () => ({ apps: [] }));
	const turn = vi.fn(() => ({ call, end }));
	const value: LocalComputerLink = { turn, ...(enabled ? { enabled } : {}) };
	return { value, turn, call, end };
}
const base = { chatId: "c1", turnId: "t1", origin: "window" as const };

describe("startComputerTurnForClaude", () => {
	it("offers the computer_* tools and routes a call through this chat's turn", async () => {
		const l = link(() => true);
		const turn = startComputerTurnForClaude({
			...base,
			link: l.value,
			ySquared: false,
		});
		expect(turn).toBeDefined();
		expect(Object.keys(turn?.tools ?? {})).toContain("computer_list_apps");
		expect(l.turn).toHaveBeenCalledWith("c1", "t1", "window");
		const run = turn?.tools.computer_list_apps?.execute as (
			input: unknown,
			options: unknown,
		) => Promise<unknown>;
		await run({}, { toolCallId: "x", messages: [] });
		expect(l.call).toHaveBeenCalledTimes(1);
		turn?.end();
		expect(l.end).toHaveBeenCalledTimes(1);
	});

	it("names the tools as Claude Code sees them in its guidance", () => {
		const turn = startComputerTurnForClaude({
			...base,
			link: link().value,
			ySquared: false,
		});
		expect(turn?.instructions((n) => `mcp__ytimesy__${n}`)).toContain(
			"mcp__ytimesy__computer_list_apps",
		);
	});

	it("with the switch off offers only the request tool, says computer use is off, and never opens a turn", () => {
		const l = link(() => false);
		const turn = startComputerTurnForClaude({
			...base,
			link: l.value,
			ySquared: false,
		});
		expect(Object.keys(turn?.tools ?? {})).toEqual(["request_computer_use"]);
		expect(l.turn).not.toHaveBeenCalled();
		const text = turn?.instructions((n) => `mcp__ytimesy__${n}`) ?? "";
		expect(text).toContain("currently OFF");
		expect(text).toContain("mcp__ytimesy__request_computer_use");
		expect(text).toMatch(/Anthropic.*not this app's tool/s);
		expect(text).not.toContain("computer_list_apps");
		expect(() => turn?.end()).not.toThrow();
	});

	it("tells a turn nothing of computer use where this app has none, even with the switch off", () => {
		const value = {
			turn: vi.fn(),
			enabled: () => false,
			available: () => false,
		} as unknown as LocalComputerLink;
		expect(
			startComputerTurnForClaude({ ...base, link: value, ySquared: false }),
		).toBeUndefined();
	});

	it("offers nothing to a Y2 turn or without a link", () => {
		const y2 = link(() => true);
		expect(
			startComputerTurnForClaude({ ...base, link: y2.value, ySquared: true }),
		).toBeUndefined();
		const y2Off = link(() => false);
		expect(
			startComputerTurnForClaude({
				...base,
				link: y2Off.value,
				ySquared: true,
			}),
		).toBeUndefined();
		expect(y2.turn).not.toHaveBeenCalled();
		expect(
			startComputerTurnForClaude({ ...base, link: undefined, ySquared: false }),
		).toBeUndefined();
	});
});
