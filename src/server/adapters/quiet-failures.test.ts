import { beforeEach, expect, it, vi } from "vitest";
import type { QuietFailureEvent } from "#/domain/quiet-failure";

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("./database", () => ({ database: () => ({ query: mocks.query }) }));

import {
	QUIET_FAILURES_PER_HOUR,
	QUIET_FAILURES_PER_PERSON_HOUR,
	quietFailureReporter,
	recordQuietFailures,
	summarizeQuietFailures,
} from "./quiet-failures";

const event: QuietFailureEvent = {
	kind: "no-effect",
	control: "send",
	build: "b1",
	client: "desktop",
	clientVersion: "0.9.4",
	routeKind: "/thread/:x",
};

beforeEach(() => {
	mocks.query.mockReset();
});

it("keeps a hash of the person, never their id", async () => {
	const reporter = await quietFailureReporter("user-123");
	expect(reporter).toMatch(/^[0-9a-f]{32}$/);
	expect(reporter).not.toContain("user-123");
	expect(await quietFailureReporter("user-123")).toBe(reporter);
	expect(await quietFailureReporter("user-456")).not.toBe(reporter);
});

it("stores the events under the person's hash with the fixed words only", async () => {
	mocks.query
		.mockResolvedValueOnce({ rows: [{ mine: 0, total: 0 }] })
		.mockResolvedValueOnce({ rows: [] });
	expect(await recordQuietFailures("user-123", [event], () => 0.5)).toBe(
		"stored",
	);
	const [sql, params] = mocks.query.mock.calls[1] as [string, unknown[]];
	expect(sql).toContain("insert into quiet_failure_event");
	expect(params[0]).toBe(await quietFailureReporter("user-123"));
	expect(JSON.parse(String(params[1]))).toEqual([event]);
	expect(JSON.stringify(params)).not.toContain("user-123");
});

it("a person over the hourly limit, or everyone over the fleet's, stores nothing", async () => {
	mocks.query.mockResolvedValueOnce({
		rows: [{ mine: QUIET_FAILURES_PER_PERSON_HOUR, total: 10 }],
	});
	expect(await recordQuietFailures("user-123", [event])).toBe("limited");
	mocks.query.mockResolvedValueOnce({
		rows: [{ mine: 0, total: QUIET_FAILURES_PER_HOUR }],
	});
	expect(await recordQuietFailures("user-123", [event])).toBe("limited");
	expect(mocks.query).toHaveBeenCalledTimes(2);
});

it("now and then deletes what is older than three days as it writes", async () => {
	mocks.query.mockResolvedValue({ rows: [{ mine: 0, total: 0 }] });
	await recordQuietFailures("user-123", [event], () => 0);
	expect(
		mocks.query.mock.calls.some(([sql]) =>
			String(sql).includes("interval '3 days'"),
		),
	).toBe(true);
});

it("the summary groups by kind, what was attempted, client and build, and prunes first", async () => {
	mocks.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({
		rows: [
			{
				kind: "no-effect",
				control: "send",
				field: null,
				client: "desktop",
				build: "b1",
				n: 3,
				reporters: 2,
			},
		],
	});
	const rows = await summarizeQuietFailures(24);
	expect(rows).toEqual([
		{
			kind: "no-effect",
			control: "send",
			field: null,
			client: "desktop",
			build: "b1",
			n: 3,
			reporters: 2,
		},
	]);
	expect(String(mocks.query.mock.calls[0]?.[0])).toContain("delete");
	expect(String(mocks.query.mock.calls[1]?.[0])).toContain("group by");
	expect(mocks.query.mock.calls[1]?.[1]).toEqual([24]);
});
