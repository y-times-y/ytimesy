import { expect, it } from "vitest";
import { journeySeconds, mergeTimes, reportSeconds } from "../scripts/ci-times";

it("adds up a journey file's tests from a job's coloured log", () => {
	const log = [
		"2026-12-26T23:37:00Z  \u001b[32m✓\u001b[39m packages/desktop/e2e/journeys/web-parity.e2e.ts\u001b[2m > \u001b[22mlists a chat\u001b[33m 34297\u001b[2mms\u001b[22m\u001b[39m",
		"2026-12-26T23:38:00Z  × packages/desktop/e2e/journeys/web-parity.e2e.ts > opens in 200 ms or less 20703ms",
		"2026-12-26T23:39:00Z  ✓ packages/desktop/e2e/journeys/first-hello.e2e.ts > says hello 5000ms",
	].join("\n");
	expect(Object.fromEntries(journeySeconds(log))).toEqual({
		"packages/desktop/e2e/journeys/web-parity.e2e.ts": 55,
		"packages/desktop/e2e/journeys/first-hello.e2e.ts": 5,
	});
});

it("names a report's files from the repository's root", () => {
	const name = "/home/runner/work/ytimesy/ytimesy/tests/a.test.ts";
	const report = { testResults: [{ name, startTime: 1000, endTime: 8500 }] };
	expect(Object.fromEntries(reportSeconds(report))).toEqual({
		"tests/a.test.ts": 7.5,
	});
});

it("takes medians, keeps what did not run, drops deleted and quick files", () => {
	const old = { "tests/kept.test.ts": 9, "tests/gone.test.ts": 30 };
	const samples = [
		new Map([
			["tests/slow.test.ts", 10],
			["tests/quick.test.ts", 1],
			["j/short.e2e.ts", 2],
		]),
		new Map([["tests/slow.test.ts", 90]]),
		new Map([["tests/slow.test.ts", 12]]),
	];
	expect(
		mergeTimes(old, samples, (file) => file !== "tests/gone.test.ts"),
	).toEqual({
		"j/short.e2e.ts": 2,
		"tests/kept.test.ts": 9,
		"tests/slow.test.ts": 12,
	});
});
