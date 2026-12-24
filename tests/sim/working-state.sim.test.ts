import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { CHAT_IDS, World } from "./working-state-world";

/**
 * Deterministic simulation of a chat's working state (docs/simulation-testing.md).
 * Events are fast-check commands; the world is the real store, turn guard,
 * queue, list source and status functions on a fake clock. After every event
 * the invariants of working-state-world.ts are checked; a failure prints the
 * shrunk event list and how to replay it.
 */

type Model = Record<string, never>;
type Cmd = fc.AsyncCommand<Model, World, true>;

/** One event: how it prints, and what it does to the world. */
function event(
	name: string,
	act: (w: World) => void | Promise<void>,
	render: "none" | "page" | "full" = "page",
): Cmd {
	return {
		check: async () => true,
		toString: () => name,
		async run(_model, w) {
			await act(w);
			// Let started promises (queue, guard) run, then check the machine and the page.
			await vi.advanceTimersByTimeAsync(0);
			w.checkMachine();
			if (render !== "none") await w.render(render === "full");
			assertClean(w);
		},
	};
}

function assertClean(w: World) {
	if (w.violations.length) throw new Error(w.violations[0]);
}

const chat = fc.nat(1);
const MS = [
	50,
	400,
	2_000,
	5_000,
	30_000,
	90_000,
	5 * 60_000,
	11 * 60_000,
	60 * 60_000,
];

const commands = [
	chat.map((i) => event(`send(chat ${i})`, (w) => w.send(i))),
	chat.map((i) => event(`progress(chat ${i})`, (w) => w.progress(i))),
	chat.map((i) => event(`toolStart(chat ${i})`, (w) => w.toolStart(i))),
	chat.map((i) => event(`toolEnd(chat ${i})`, (w) => w.toolEnd(i))),
	chat.map((i) => event(`holdChild(chat ${i})`, (w) => w.hold(i))),
	chat.map((i) => event(`releaseChild(chat ${i})`, (w) => w.release(i))),
	chat.map((i) => event(`finish(chat ${i})`, (w) => w.finish(i))),
	chat.map((i) => event(`fail(chat ${i})`, (w) => w.fail(i))),
	chat.map((i) => event(`stop(chat ${i})`, (w) => w.stop(i))),
	fc
		.boolean()
		.map((r) =>
			event(`runnerDies(${r ? "restarting" : "gone"})`, (w) => w.die(r)),
		),
	fc.constant(event("runnerBack", (w) => w.back())),
	chat.map((i) =>
		event(`switchTo(chat ${i})`, (w) =>
			w.switchTo(
				[
					"11111111-1111-4111-8111-111111111111",
					"22222222-2222-4222-8222-222222222222",
				][i] as string,
			),
		),
	),
	// The chat ends while the person is in the other one; they come back after a while.
	chat.map((i) =>
		event(`endWhileAway(chat ${i})`, async (w) => {
			w.switchTo(CHAT_IDS[(i + 1) % 2] as string);
			await w.finish(i);
			await vi.advanceTimersByTimeAsync(6_000);
			// The page keeps its list current while the person is elsewhere.
			await w.render(false);
			w.switchTo(CHAT_IDS[i] as string);
		}),
	),
	// An older read, the server's record, the browser's copy: at any moment, whatever it says.
	fc
		.constantFrom("idle", "completed", "failed", "running")
		.map((status) =>
			event(`viewFromElsewhere(${status})`, (w) =>
				w.fromElsewhere(status as never),
			),
		),
	fc.constant(event("pageRefresh", () => undefined, "full")),
	fc.constantFrom(...MS).map((ms) =>
		event(`advance(${ms}ms)`, async (w) => {
			// In slices, so the guard and sweep timers fire in order and the page keeps drawing.
			let left = ms;
			while (left > 0) {
				const step = Math.min(left, 60_000);
				await vi.advanceTimersByTimeAsync(step);
				left -= step;
				w.checkMachine();
				await w.render(false);
				assertClean(w);
			}
		}),
	),
];

const RUNS = Number(process.env.SIM_RUNS ?? 2000);
const seedEnv = process.env.SIM_SEED;
const seed = seedEnv === "random" ? Date.now() : Number(seedEnv ?? 20261220);

describe("working state simulation", () => {
	it(`holds its invariants over ${RUNS} random event sequences`, async () => {
		const property = fc.asyncProperty(
			fc.commands(commands, { maxCommands: 45, size: "max" }),
			async (cmds) => {
				const world = await World.create();
				try {
					await fc.asyncModelRun(
						() => ({ model: {} as Model, real: world }),
						cmds,
					);
				} finally {
					world.dispose();
				}
			},
		);
		try {
			await fc.assert(property, {
				seed,
				numRuns: RUNS,
				endOnFailure: false,
			});
		} catch (error) {
			const text = String((error as Error).message);
			const failedAfter = /after (\d+) tests/.exec(text)?.[1];
			throw new Error(
				`${text}\n\nReplay (same events, same shrunk trace): SIM_SEED=${seed} pnpm vitest run tests/sim${failedAfter ? `  (fails at run ${failedAfter})` : ""}`,
			);
		}
		expect(true).toBe(true);
	}, 600_000);
});
