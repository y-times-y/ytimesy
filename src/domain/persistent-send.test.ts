import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	ATTEMPT_QUIET_MS,
	PERSISTENT_SEND_GIVE_UP_MS,
	persistentSend,
} from "./persistent-send";
import { SendStoppedError } from "./sends-in-order";

// 2026-12-28, measured on a phone's connection: a message sent while the
// network changed said "Sending did not finish" and came back to the box, and
// the server answered it a second later.
const lost = () => Promise.reject(new TypeError("Failed to fetch"));
const never = () => new Promise<never>(() => undefined);

function rig(
	attempts: (() => Promise<string>)[],
	options: { landed?: () => Promise<string | null>; repeatable?: boolean } = {},
) {
	let back = () => {};
	const stop = new AbortController();
	const onWaiting = vi.fn();
	const attempt = vi.fn(
		(_signal: AbortSignal) => (attempts.shift() ?? never)() as Promise<string>,
	);
	const landed = vi.fn(options.landed ?? (async () => null));
	const result = persistentSend({
		attempt,
		landed,
		lost: (error) => error instanceof TypeError,
		repeatable: options.repeatable ?? true,
		onWaiting,
		stopped: stop.signal,
		watchReturn: (wake) => {
			back = () => wake(Number.POSITIVE_INFINITY);
			return () => {};
		},
	});
	const seen = vi.fn();
	const failed = vi.fn();
	result.then(seen, failed);
	return { attempt, landed, onWaiting, stop, seen, failed, back: () => back() };
}

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

it("gives the answer of a send that goes through", async () => {
	const r = rig([async () => "view"]);
	await vi.advanceTimersByTimeAsync(0);
	expect(r.seen).toHaveBeenCalledWith("view");
	expect(r.onWaiting).not.toHaveBeenCalled();
});

it("sends again by itself as soon as the connection is back", async () => {
	const r = rig([lost, async () => "view"], { landed: lost });
	await vi.advanceTimersByTimeAsync(0);
	expect(r.onWaiting).toHaveBeenCalled();
	expect(r.failed).not.toHaveBeenCalled();
	r.landed.mockResolvedValue(null);
	r.back();
	await vi.advanceTimersByTimeAsync(0);
	expect(r.attempt).toHaveBeenCalledTimes(2);
	expect(r.seen).toHaveBeenCalledWith("view");
});

it("keeps trying without any event from the browser", async () => {
	const r = rig([lost, lost, lost, async () => "view"]);
	await vi.advanceTimersByTimeAsync(60_000);
	expect(r.seen).toHaveBeenCalledWith("view");
});

it("finds a message the server has though its answer was lost, and sends it once", async () => {
	const r = rig([lost], { landed: async () => "held" });
	await vi.advanceTimersByTimeAsync(0);
	expect(r.seen).toHaveBeenCalledWith("held");
	expect(r.attempt).toHaveBeenCalledTimes(1);
});

it("a request that hangs is not a failure: it is checked, then sent again", async () => {
	const r = rig([never, async () => "view"]);
	await vi.advanceTimersByTimeAsync(ATTEMPT_QUIET_MS);
	expect(r.onWaiting).toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(30_000);
	expect(r.failed).not.toHaveBeenCalled();
	expect(r.seen).toHaveBeenCalledWith("view");
});

it("takes the late answer of the first request", async () => {
	let answer = (_: string) => {};
	const r = rig([
		() =>
			new Promise<string>((resolve) => {
				answer = resolve;
			}),
	]);
	await vi.advanceTimersByTimeAsync(ATTEMPT_QUIET_MS * 3);
	answer("late");
	await vi.advanceTimersByTimeAsync(0);
	expect(r.seen).toHaveBeenCalledWith("late");
});

it("a refusal of the server is told at once", async () => {
	const r = rig([() => Promise.reject(new Error("Connect GitHub first."))]);
	await vi.advanceTimersByTimeAsync(0);
	expect(r.failed.mock.calls[0]?.[0]).toMatchObject({
		message: "Connect GitHub first.",
	});
	expect(r.attempt).toHaveBeenCalledTimes(1);
});

it("a new chat's first message is not sent beside a request still on its way", async () => {
	const r = rig([never, async () => "view"], { repeatable: false });
	await vi.advanceTimersByTimeAsync(60_000);
	expect(r.attempt).toHaveBeenCalledTimes(1);
	expect(r.landed.mock.calls.length).toBeGreaterThan(1);
	// One known to have failed goes again.
	const failed = rig([lost, async () => "view"], { repeatable: false });
	await vi.advanceTimersByTimeAsync(5_000);
	expect(failed.seen).toHaveBeenCalledWith("view");
});

it("gives the text back after minutes without a connection, trying once more first", async () => {
	const r = rig(Array.from({ length: 500 }, () => lost));
	await vi.advanceTimersByTimeAsync(PERSISTENT_SEND_GIVE_UP_MS - 1_000);
	expect(r.failed).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(20_000);
	expect(r.failed).toHaveBeenCalled();
	// A laptop that slept past the limit: its first try after waking still counts.
	const slept = rig([lost, async () => "view"]);
	await vi.advanceTimersByTimeAsync(0);
	vi.setSystemTime(Date.now() + 60 * 60_000);
	await vi.advanceTimersByTimeAsync(20_000);
	expect(slept.seen).toHaveBeenCalledWith("view");
});

it("Stop gives a waiting message back and sends nothing more", async () => {
	const r = rig([lost, async () => "view"]);
	await vi.advanceTimersByTimeAsync(0);
	expect(r.failed).not.toHaveBeenCalled();
	r.stop.abort();
	await vi.advanceTimersByTimeAsync(60_000);
	expect(r.failed.mock.calls[0]?.[0]).toBeInstanceOf(SendStoppedError);
	expect(r.attempt).toHaveBeenCalledTimes(1);
});

it("Stop leaves a request that is on its way, and never sends it again", async () => {
	let answer = (_: string) => {};
	const r = rig([
		() =>
			new Promise<string>((resolve) => {
				answer = resolve;
			}),
	]);
	await vi.advanceTimersByTimeAsync(ATTEMPT_QUIET_MS + 1_000);
	r.stop.abort();
	await vi.advanceTimersByTimeAsync(60_000);
	expect(r.failed).not.toHaveBeenCalled();
	expect(r.attempt).toHaveBeenCalledTimes(1);
	answer("late");
	await vi.advanceTimersByTimeAsync(0);
	expect(r.seen).toHaveBeenCalledWith("late");
});

it("a new chat's first message goes again once its network is gone and the server never got it", async () => {
	const r = rig([never, async () => "view"], { repeatable: false });
	await vi.advanceTimersByTimeAsync(25_000);
	r.back();
	await vi.advanceTimersByTimeAsync(5_000);
	expect(r.attempt.mock.calls[0]?.[0].aborted).toBe(true);
	expect(r.seen).toHaveBeenCalledWith("view");
});

it("a check that hangs on the dead connection does not hold up the answer", async () => {
	let answer = (_: string) => {};
	const r = rig(
		[
			() =>
				new Promise<string>((resolve) => {
					answer = resolve;
				}),
		],
		{ landed: never },
	);
	await vi.advanceTimersByTimeAsync(ATTEMPT_QUIET_MS + 1_000);
	answer("late");
	await vi.advanceTimersByTimeAsync(0);
	expect(r.seen).toHaveBeenCalledWith("late");
});
