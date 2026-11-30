import { describe, expect, it } from "vitest";
import {
	connectionVerdict,
	formatBytes,
	formatTable,
	groupActive,
	lsnToBytes,
	normalizeStatement,
	smallestComfortableSize,
	walBytesPerSecond,
	walVerdict,
} from "../../scripts/db-load-report-lib";

describe("WAL maths", () => {
	it("parses LSNs", () => {
		expect(lsnToBytes("0/10")).toBe(16n);
		expect(lsnToBytes("1/0")).toBe(4_294_967_296n);
	});
	it("computes bytes per second across the 32-bit boundary", () => {
		expect(walBytesPerSecond("0/FFFFFFF0", "1/0000000F", 1)).toBe(31);
		expect(walBytesPerSecond("0/0", "0/11E1A300", 30)).toBe(10_000_000);
	});
	it("rejects bad input", () => {
		expect(() => lsnToBytes("nope")).toThrow();
		expect(() => walBytesPerSecond("0/10", "0/0", 30)).toThrow();
		expect(() => walBytesPerSecond("0/0", "0/10", 0)).toThrow();
	});
});

describe("verdicts", () => {
	it("picks the smallest size with half the baseline free", () => {
		expect(smallestComfortableSize(5)).toBe("Micro");
		expect(smallestComfortableSize(10)).toBe("Small");
		expect(smallestComfortableSize(19)).toBe("Medium");
		expect(smallestComfortableSize(25)).toBeNull();
	});
	it("warns without headroom and stops over Medium", () => {
		expect(walVerdict(5).level).toBe("ok");
		expect(walVerdict(25).level).toBe("warn");
		const stop = walVerdict(45);
		expect(stop.level).toBe("stop");
		expect(stop.lines[0]).toContain("STOP");
	});
	it("judges connections", () => {
		expect(connectionVerdict(10, 60).level).toBe("ok");
		expect(connectionVerdict(20, 60).level).toBe("warn");
		expect(connectionVerdict(55, 60).level).toBe("stop");
	});
});

describe("formatting", () => {
	it("formats bytes", () => {
		expect(formatBytes(512)).toBe("512 B");
		expect(formatBytes(1_500_000)).toBe("1.5 MB");
	});
	it("removes literals from statements", () => {
		expect(
			normalizeStatement("update t set a = 'secret', b = 42 where id = 'x''y'"),
		).toBe("update t set a = ?, b = ? where id = ?");
	});
	it("groups active statements", () => {
		const groups = groupActive([
			{ query: "select 1 from t where id = 5", seconds: 1 },
			{ query: "select 1 from t where id = 9", seconds: 4 },
			{ query: "vacuum", seconds: 2 },
		]);
		expect(groups[0]).toEqual({
			statement: "select ? from t where id = ?",
			count: 2,
			longestSeconds: 4,
		});
	});
	it("renders a table", () => {
		expect(formatTable([{ a: "x", bb: 1 }])).toBe("  a  bb\n  x  1");
		expect(formatTable([])).toBe("  (none)");
	});
});
