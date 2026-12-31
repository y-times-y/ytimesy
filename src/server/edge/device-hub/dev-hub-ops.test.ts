import { describe, expect, it } from "vitest";
import {
	changeLogger,
	type DevHubAdapters,
	developmentHubOps,
} from "./dev-hub-ops";

function fake(userHubUsers: string | undefined = "*") {
	const calls: unknown[][] = [];
	const adapters: DevHubAdapters = {
		deviceActive: async (...a) => (calls.push(["active", ...a]), true),
		touch: async (...a) => (calls.push(["touch", ...a]), true),
		offline: async (...a) => calls.push(["offline", ...a]),
		changed: async (...a) => calls.push(["changed", ...a]),
		ended: async (...a) => calls.push(["ended", ...a]),
		inboxList: async (...a) => (calls.push(["list", ...a]), [{ id: "r1" }]),
		inboxAck: async (...a) => (calls.push(["ack", ...a]), 2),
		userHubUsers: () => userHubUsers,
	};
	return { calls, ops: developmentHubOps(adapters) };
}

describe("the development hub's database ops", () => {
	it("answers presence through the device table, marking it as written by the hub", async () => {
		const { calls, ops } = fake();
		expect(
			await ops("present", {
				userId: "u",
				deviceId: "d",
				running: 2,
				name: "Mac",
				publicKey: "k",
			}),
		).toEqual({ active: true });
		expect(calls[0]).toEqual([
			"touch",
			"u",
			"d",
			{ running: 2, name: "Mac", publicKey: "k", viaHub: true },
		]);
	});

	it("answers active, offline, and the inbox", async () => {
		const { calls, ops } = fake();
		expect(await ops("active", { userId: "u", deviceId: "d" })).toEqual({
			active: true,
		});
		expect(await ops("offline", { userId: "u", deviceId: "d" })).toEqual({});
		expect(await ops("inbox-list", { userId: "u", deviceId: "d" })).toEqual({
			rows: [{ id: "r1" }],
		});
		expect(
			await ops("inbox-ack", { userId: "u", deviceId: "d", ids: ["a", "b"] }),
		).toEqual({ n: 2 });
		expect(calls.map((c) => c[0])).toEqual([
			"active",
			"offline",
			"list",
			"ack",
		]);
	});

	it("notes a changed chat only for users with the user hub on, as the edge does", async () => {
		const on = fake("*");
		await on.ops("changed", { userId: "u", chatId: "c" });
		expect(on.calls).toEqual([["changed", "u", "c"]]);
		const off = fake("");
		await off.ops("changed", { userId: "u", chatId: "c" });
		expect(off.calls).toEqual([]);
	});

	it("leaves an unknown op to the harness default", async () => {
		expect(await fake().ops("nope", { userId: "u", deviceId: "d" })).toBe(
			undefined,
		);
	});
});

describe("the dev edge's log", () => {
	it("prints a repeated refusal once, then the count when the line changes", () => {
		const lines: string[] = [];
		const log = changeLogger((line) => lines.push(line));
		for (let i = 0; i < 5; i++) log("hub", "edge 401 /box/v1/device/hub");
		expect(lines).toEqual(["edge 401 /box/v1/device/hub"]);
		log("hub", "edge 200 /box/v1/device/hub");
		expect(lines).toEqual([
			"edge 401 /box/v1/device/hub",
			"edge 401 /box/v1/device/hub (x5 so far)",
			"edge 200 /box/v1/device/hub",
		]);
	});
});
