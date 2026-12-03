import { expect, it, vi } from "vitest";
import { onUserHubWake, wakeUserHub } from "./user-hub-wake";

it("wakes every listener of the user named, and only that user's", () => {
	const a1 = vi.fn();
	const a2 = vi.fn();
	const b = vi.fn();
	onUserHubWake("user-a", a1);
	onUserHubWake("user-a", a2);
	onUserHubWake("user-b", b);
	wakeUserHub("user-a");
	expect(a1).toHaveBeenCalledTimes(1);
	expect(a2).toHaveBeenCalledTimes(1);
	expect(b).not.toHaveBeenCalled();
});

it("stops waking a listener once it unsubscribes, and survives one that throws", () => {
	const bad = vi.fn(() => {
		throw new Error("boom");
	});
	const good = vi.fn();
	const stopBad = onUserHubWake("user-c", bad);
	onUserHubWake("user-c", good);
	wakeUserHub("user-c");
	expect(good).toHaveBeenCalledTimes(1);
	stopBad();
	wakeUserHub("user-c");
	expect(bad).toHaveBeenCalledTimes(1);
	expect(good).toHaveBeenCalledTimes(2);
	wakeUserHub("nobody-listens");
});
