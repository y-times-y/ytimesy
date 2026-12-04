import { describe, expect, it } from "vitest";
import { startSetupReads } from "./turn-setup-reads";

const after = <T>(ms: number, value: T) =>
	new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

describe("startSetupReads", () => {
	it("runs the reads together: the cost is the slowest, not the sum", async () => {
		const started = Date.now();
		const reads = startSetupReads({
			connection: () => after(120, "c"),
			metadata: () => after(120, "m"),
			secrets: () => after(120, "s"),
			plugins: () => after(120, "p"),
		});
		const values = await Promise.all([
			reads.connection,
			reads.metadata,
			reads.secrets,
			reads.plugins,
		]);
		const elapsed = Date.now() - started;
		expect(values).toEqual(["c", "m", "s", "p"]);
		expect(elapsed).toBeLessThan(120 * 2);
	});

	it("starts every read before the first one finishes", async () => {
		const events: string[] = [];
		const read = (name: string, ms: number) => async () => {
			events.push(`start ${name}`);
			await after(ms, null);
			events.push(`end ${name}`);
			return name;
		};
		const reads = startSetupReads({ a: read("a", 30), b: read("b", 10) });
		await Promise.all([reads.a, reads.b]);
		expect(events).toEqual(["start a", "start b", "end b", "end a"]);
	});

	it("a failure surfaces where it is awaited, never as an unhandled rejection", async () => {
		const unhandled: unknown[] = [];
		const listener = (reason: unknown) => unhandled.push(reason);
		process.on("unhandledRejection", listener);
		const reads = startSetupReads({
			bad: () => Promise.reject(new Error("boom")),
			good: () => after(5, "ok"),
		});
		await after(30, null);
		process.off("unhandledRejection", listener);
		expect(unhandled).toEqual([]);
		await expect(reads.bad).rejects.toThrow("boom");
		await expect(reads.good).resolves.toBe("ok");
	});
});
