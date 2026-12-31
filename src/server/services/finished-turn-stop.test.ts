import { expect, it, vi } from "vitest";
import { apiTurnFailureMessage } from "#/domain/api-turn-failure";
import {
	CommandStopUnconfirmed,
	stopFinishedTurnCommands,
} from "./finished-turn-stop";

const signal = new AbortController().signal;

it("gives a stalled machine more time instead of failing finished work", async () => {
	const limits: number[] = [];
	const machineAnswers = vi.fn(async () => true);
	await stopFinishedTurnCommands({
		signal,
		machineAnswers,
		stop: async (timeoutMs) => {
			limits.push(timeoutMs);
			// It needs 45 s: the first two tries are cut off.
			if (timeoutMs < 45_000) throw new Error("cut off");
		},
	});
	expect(limits).toEqual([10_000, 30_000, 60_000]);
	expect(machineAnswers).toHaveBeenCalledTimes(2);
});

it("says the machine stopped answering, not that Git access is wrong", async () => {
	const stop = vi.fn(async () => {
		throw new Error("ytimesy could not redact this output");
	});
	const failure = await stopFinishedTurnCommands({
		signal,
		stop,
		machineAnswers: async () => false,
	}).catch((error) => error);
	expect(failure).toBeInstanceOf(CommandStopUnconfirmed);
	expect(stop).toHaveBeenCalledTimes(1);
	expect(apiTurnFailureMessage("commit", failure)).toContain(
		"machine stopped answering",
	);
	expect(apiTurnFailureMessage("commit", new Error("hook"))).toContain(
		"commit hooks",
	);
});

it("ends at once for a turn the person stopped", async () => {
	const stopped = new AbortController();
	stopped.abort();
	const error = new Error("cut off");
	await expect(
		stopFinishedTurnCommands({
			signal: stopped.signal,
			machineAnswers: async () => true,
			stop: () => Promise.reject(error),
		}),
	).rejects.toBe(error);
});
