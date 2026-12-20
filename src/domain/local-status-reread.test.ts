import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rereadOnComputerStatus } from "./local-status-reread";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function computer() {
	let listener: ((state: unknown) => void) | undefined;
	const off = vi.fn();
	return {
		bridge: {
			onStatus: (next: (state: unknown) => void) => {
				listener = next;
				return off;
			},
		},
		emit: () => listener?.({ status: "running" }),
		off,
	};
}

it("re-reads a chat shown as working when the computer's status changes, once for a burst", () => {
	const { bridge, emit } = computer();
	const reread = vi.fn();
	rereadOnComputerStatus(bridge, () => true, reread);
	emit();
	emit();
	emit();
	expect(reread).not.toHaveBeenCalled();
	vi.advanceTimersByTime(500);
	expect(reread).toHaveBeenCalledTimes(1);
});

it("keeps reading with growing gaps while the chat still shows working, then stops", () => {
	const { bridge, emit } = computer();
	const reread = vi.fn();
	rereadOnComputerStatus(bridge, () => true, reread);
	emit();
	vi.advanceTimersByTime(60_000);
	expect(reread).toHaveBeenCalledTimes(5);
	vi.advanceTimersByTime(60_000);
	expect(reread).toHaveBeenCalledTimes(5);
});

it("stops reading as soon as the chat no longer shows working", () => {
	const { bridge, emit } = computer();
	const reread = vi.fn();
	let working = true;
	rereadOnComputerStatus(bridge, () => working, reread);
	emit();
	vi.advanceTimersByTime(500);
	working = false;
	vi.advanceTimersByTime(60_000);
	expect(reread).toHaveBeenCalledTimes(1);
});

it("leaves a chat that is not shown as working alone", () => {
	const { bridge, emit } = computer();
	const reread = vi.fn();
	rereadOnComputerStatus(bridge, () => false, reread);
	emit();
	vi.advanceTimersByTime(1000);
	expect(reread).not.toHaveBeenCalled();
});

it("stops listening and drops a waiting re-read when it is torn down", () => {
	const { bridge, emit, off } = computer();
	const reread = vi.fn();
	const stop = rereadOnComputerStatus(bridge, () => true, reread);
	emit();
	stop();
	vi.advanceTimersByTime(1000);
	expect(off).toHaveBeenCalled();
	expect(reread).not.toHaveBeenCalled();
});

it("does nothing outside the desktop app", () => {
	expect(rereadOnComputerStatus(undefined, () => true, vi.fn())).toBeTypeOf(
		"function",
	);
});
