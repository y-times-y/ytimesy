import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BackgroundJob } from "../../domain/background-job";

const queries: string[] = [];
let drops = 0;

vi.mock("./database", () => ({
	database: () => ({
		query: async (text: string) => {
			queries.push(text.trim().split(/\s+/)[0] ?? "");
			if (drops > 0) {
				drops -= 1;
				throw new Error("Connection terminated unexpectedly");
			}
			return { rows: [{ state: "queued" }] };
		},
	}),
}));

const { insertJob } = await import("./background-job-store");

const job = {
	id: "job-1",
	kind: "maintenance",
	action: "reconcile",
} as unknown as BackgroundJob;

describe("insertJob", () => {
	beforeEach(() => {
		queries.length = 0;
		drops = 0;
	});

	it("records the job once", async () => {
		expect(await insertJob(job)).toEqual({ state: "queued", created: true });
		expect(queries).toEqual(["insert"]);
	});

	it("repeats the insert when the connection drops mid-statement (it is idempotent by id): a turn in a chat object must not fail on one dropped connection", async () => {
		drops = 2;
		expect(await insertJob(job)).toEqual({ state: "queued", created: true });
		expect(queries).toEqual(["insert", "insert", "insert"]);
	});

	it("gives up after the retries", async () => {
		drops = 5;
		await expect(insertJob(job)).rejects.toThrow("Connection terminated");
	});
});
