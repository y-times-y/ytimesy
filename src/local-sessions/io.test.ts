import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	linesBackward,
	linesForward,
	sharedRead,
	skippedLineCount,
	withLineLimit,
	withSharedReads,
} from "./io.ts";

let directory: string;
beforeEach(() => {
	directory = fs.mkdtempSync(path.join(os.tmpdir(), "io-lines-"));
});
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

function write(lines: string[]) {
	const file = path.join(directory, "t.jsonl");
	fs.writeFileSync(file, `${lines.join("\n")}\n`);
	return file;
}

describe("a line over the cap is skipped, never decoded", () => {
	const lines = [
		"first",
		"x".repeat(50_000),
		"middle",
		"y".repeat(9_000),
		"last",
	];

	it("without a cap every line comes back, forward and backward", () => {
		const file = write(lines);
		expect([...linesForward(file, 1024)]).toEqual(lines);
		expect([...linesBackward(file, 1024)]).toEqual([...lines].reverse());
	});

	it("with a cap the long ones are left out and counted, across chunk edges", () => {
		const file = write(lines);
		for (const chunk of [7, 1024, 4096, 1 << 20]) {
			const forward = withLineLimit(10_000, () => [
				...linesForward(file, chunk),
			]);
			expect(forward.value).toEqual(["first", "middle", lines[3], "last"]);
			expect(forward.skipped).toBe(1);
			const backward = withLineLimit(10_000, () => [
				...linesBackward(file, chunk),
			]);
			expect(backward.value).toEqual(forward.value.slice().reverse());
			expect(backward.skipped).toBe(1);
		}
	});

	it("a cap that is over the last line, with no trailing newline, drops it too", () => {
		const file = path.join(directory, "n.jsonl");
		fs.writeFileSync(file, `a\n${"z".repeat(5000)}`);
		const forward = withLineLimit(100, () => [...linesForward(file, 64)]);
		expect(forward.value).toEqual(["a"]);
		expect(forward.skipped).toBe(1);
		const backward = withLineLimit(100, () => [...linesBackward(file, 64)]);
		expect(backward.value).toEqual(["a"]);
		expect(backward.skipped).toBe(1);
	});

	it("the cap ends with the call", () => {
		const file = write(lines);
		withLineLimit(10, () => [...linesForward(file)]);
		expect([...linesForward(file)]).toEqual(lines);
		expect(skippedLineCount()).toBe(0);
	});

	it("a transcript of many lines is read in time linear in its size", () => {
		const file = write(["head", "q".repeat(40 * 1024 * 1024), "tail"]);
		const started = Date.now();
		expect([...linesBackward(file)]).toHaveLength(3);
		expect(Date.now() - started).toBeLessThan(3000);
	});
});

describe("a read shared inside one session's build", () => {
	it("runs once under withSharedReads, every time outside it", () => {
		let runs = 0;
		const read = () => sharedRead("k", () => ++runs);
		expect(read()).toBe(1);
		expect(read()).toBe(2);
		runs = 0;
		withSharedReads(() => {
			expect(read()).toBe(1);
			expect(read()).toBe(1);
		});
		expect(runs).toBe(1);
	});
});
