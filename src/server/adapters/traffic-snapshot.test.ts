import { expect, it } from "vitest";
import { TRAFFIC_SNAPSHOT_SQL, trafficSnapshot } from "./traffic-snapshot";

it("maps the overall row and the per-family rows", async () => {
	let sql = "";
	let values: unknown[] = [];
	const snapshot = await trafficSnapshot(async (text, params) => {
		sql = text;
		values = params;
		return {
			rows: [
				{
					family: "claude",
					turns: "7",
					finished: "6",
					failed: "4",
					p90_wait: 0,
					stuck: "0",
				},
				{
					family: null,
					turns: "12",
					finished: "10",
					failed: "4",
					p90_wait: "75.5",
					stuck: "2",
				},
			],
		};
	});
	expect(snapshot).toEqual({
		turns: 12,
		finished: 10,
		failed: 4,
		p90QueueWaitSeconds: 75.5,
		stuck: 2,
		families: [{ family: "claude", finished: 6, failed: 4 }],
	});
	expect(sql).toBe(TRAFFIC_SNAPSHOT_SQL);
	expect(values).toEqual(["ytimesy-test-account", "^ytimesy-load-[0-9]{3}$"]);
});

it("is empty when there is no traffic", async () => {
	expect(await trafficSnapshot(async () => ({ rows: [] }))).toEqual({
		turns: 0,
		finished: 0,
		failed: 0,
		p90QueueWaitSeconds: 0,
		stuck: 0,
		families: [],
	});
});

it("leaves out test, load, canary and child chats", () => {
	expect(TRAFFIC_SNAPSHOT_SQL).toContain("t.user_id <> $1");
	expect(TRAFFIC_SNAPSHOT_SQL).toContain("t.user_id !~ $2");
	expect(TRAFFIC_SNAPSHOT_SQL).toContain("chat_role is distinct from 'canary'");
	expect(TRAFFIC_SNAPSHOT_SQL).toContain("parent_session_id is null");
});
