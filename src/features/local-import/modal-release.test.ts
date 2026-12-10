import { afterEach, describe, expect, it, vi } from "vitest";
import { releaseModalLocks, withinTime } from "./modal-release";

afterEach(() => {
	vi.useRealTimers();
});

const page = (pointerEvents: string, modalOpen: boolean) => ({
	body: { style: { pointerEvents } },
	querySelector: () => (modalOpen ? {} : null),
});

describe("releasing a dialog's lock on the page", () => {
	it("gives the body back when no modal is left", () => {
		const doc = page("none", false);
		expect(releaseModalLocks(doc)).toBe(true);
		expect(doc.body.style.pointerEvents).toBe("");
	});
	it("leaves the lock alone while another modal is open", () => {
		const doc = page("none", true);
		expect(releaseModalLocks(doc)).toBe(false);
		expect(doc.body.style.pointerEvents).toBe("none");
	});
});

describe("withinTime", () => {
	it("answers with the fallback when the work takes too long, and with the work when it is quick", async () => {
		vi.useFakeTimers();
		const slow = withinTime(
			new Promise<string>(() => undefined),
			15_000,
			"late",
		);
		await vi.advanceTimersByTimeAsync(15_000);
		await expect(slow).resolves.toBe("late");
		await expect(
			withinTime(Promise.resolve("ok"), 15_000, "late"),
		).resolves.toBe("ok");
	});
});
