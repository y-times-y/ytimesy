import { describe, expect, it } from "vitest";
import {
	claudeRunnerHasRoom,
	waitForClaudeRunnerRoom,
} from "./claude-runner-room";

const mib = (n: number) => n * 1024;
const box = (available: number, runs: number[] = []) =>
	[`available ${mib(available)}`, ...runs.map((rss) => `run ${mib(rss)}`)].join(
		"\n",
	);

describe("room for one more Claude run on a runner box", () => {
	it("counts free memory, and what runs that just started will still take", () => {
		expect(claudeRunnerHasRoom(box(1500))).toBe(true);
		expect(claudeRunnerHasRoom(box(400, [300, 300]))).toBe(false);
		// Five started in the same second: 1500 free now, 1500 already spoken for.
		expect(claudeRunnerHasRoom(box(1500, [1, 1, 1, 1, 1]))).toBe(false);
		expect(claudeRunnerHasRoom("")).toBeNull();
	});

	const wait = async (answers: string[], over = {}) => {
		let at = 0;
		let looks = 0;
		const room = await waitForClaudeRunnerRoom({
			shell: async () => ({
				exitCode: 0,
				stdout: answers[Math.min(looks++, answers.length - 1)] as string,
			}),
			signal: new AbortController().signal,
			deadline: Number.POSITIVE_INFINITY,
			sleep: async (ms) => {
				at += ms;
			},
			now: () => at,
			...over,
		});
		return { room, looks, waited: at };
	};

	it("starts at once with room, and never waits on a box that cannot say", async () => {
		expect(await wait([box(1500)])).toEqual({
			room: true,
			looks: 1,
			waited: 0,
		});
		expect((await wait(["awk: not found"])).waited).toBe(0);
	});

	it("waits for a run to finish, then starts", async () => {
		const out = await wait([box(200, [300]), box(200, [300]), box(900)]);
		expect(out).toEqual({ room: true, looks: 3, waited: 6000 });
	});

	it("gives up after its wait, or at the step's end", async () => {
		expect((await wait([box(200)])).room).toBe(false);
		const short = await wait([box(200)], { deadline: 10_000 });
		expect(short.room).toBe(false);
		expect(short.waited).toBeLessThan(10_000);
	});
});
