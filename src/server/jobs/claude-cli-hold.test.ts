import { afterEach, expect, it, vi } from "vitest";
import {
	claudeStartsHeld,
	holdClaudeStarts,
	untilClaudeMayStart,
} from "./claude-cli-hold";

afterEach(() => {
	holdClaudeStarts(false);
	vi.useRealTimers();
});

it("a Claude start waits while the CLI's file is being replaced", async () => {
	await untilClaudeMayStart();
	holdClaudeStarts(true);
	expect(claudeStartsHeld()).toBe(true);
	let started = false;
	const start = untilClaudeMayStart().then(() => {
		started = true;
	});
	await Promise.resolve();
	expect(started).toBe(false);
	holdClaudeStarts(false);
	await start;
	expect(claudeStartsHeld()).toBe(false);
});

it("never waits for ever: a release that never came is not a stuck chat", async () => {
	vi.useFakeTimers();
	holdClaudeStarts(true);
	const start = untilClaudeMayStart(1_000);
	await vi.advanceTimersByTimeAsync(1_000);
	await start;
});
