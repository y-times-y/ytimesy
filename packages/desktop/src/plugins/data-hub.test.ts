import { describe, expect, it } from "vitest";
import { createDataHub, type DataHubEvent } from "./data-hub.ts";

function setup() {
	let clock = 1000;
	const events: DataHubEvent[] = [];
	const hub = createDataHub({
		onEvent: (event) => events.push(event),
		now: () => clock,
	});
	return {
		hub,
		events,
		tick: (ms: number) => {
			clock += ms;
		},
	};
}

describe("the plugin data hub", () => {
	it("keeps the latest value per plugin and key, and tells listeners", () => {
		const { hub, events } = setup();
		expect(hub.publish("a", "checks", JSON.stringify({ n: 1 }))).toBe("ok");
		expect(hub.publish("a", "checks", JSON.stringify({ n: 2 }))).toBe("ok");
		expect(hub.get("a", "checks")).toEqual({ value: { n: 2 }, at: 1000 });
		expect(events.map((event) => event.data?.value)).toEqual([
			{ n: 1 },
			{ n: 2 },
		]);
	});
	it("namespaces keys by plugin id", () => {
		const { hub } = setup();
		hub.publish("a", "k", "1");
		hub.publish("b", "k", "2");
		expect(hub.get("a", "k")?.value).toBe(1);
		expect(hub.get("b", "k")?.value).toBe(2);
		expect(hub.get("c", "k")).toBeNull();
	});
	it("refuses bad keys, non-JSON and oversized values, keeping the old value", () => {
		const { hub } = setup();
		hub.publish("a", "k", "1");
		for (const key of ["../x", "_a", "", "x".repeat(65), "a b"])
			expect(hub.publish("a", key, "1")).toBe("bad-key");
		expect(hub.publish("a", "k", "{nope")).toBe("not-json");
		expect(hub.publish("a", "k", undefined)).toBe("not-json");
		expect(hub.publish("a", "k", JSON.stringify("x".repeat(256 * 1024)))).toBe(
			"too-large",
		);
		expect(hub.get("a", "k")?.value).toBe(1);
	});
	it("caps publishes at 10 per second per plugin, then allows more later", () => {
		const { hub, tick } = setup();
		for (let i = 0; i < 10; i++)
			expect(hub.publish("a", "k", `${i}`)).toBe("ok");
		expect(hub.publish("a", "k", "99")).toBe("too-fast");
		expect(hub.publish("b", "k", "1")).toBe("ok");
		expect(hub.get("a", "k")?.value).toBe(9);
		tick(1001);
		expect(hub.publish("a", "k", "100")).toBe("ok");
	});
	it("keeps at most 32 keys per plugin", () => {
		const { hub, tick } = setup();
		for (let i = 0; i < 32; i++) {
			expect(hub.publish("a", `k${i}`, "1")).toBe("ok");
			tick(200);
		}
		expect(hub.publish("a", "extra", "1")).toBe("too-many-keys");
		expect(hub.publish("a", "k0", "2")).toBe("ok");
	});
	it("clears a plugin's data and tells listeners when it stops", () => {
		const { hub, events } = setup();
		hub.publish("a", "k1", "1");
		hub.publish("a", "k2", "1");
		hub.publish("b", "k1", "1");
		events.length = 0;
		hub.clear("a");
		expect(events).toEqual([
			{ plugin: "a", key: "k1", data: null },
			{ plugin: "a", key: "k2", data: null },
		]);
		expect(hub.get("a", "k1")).toBeNull();
		expect(hub.get("b", "k1")?.value).toBe(1);
	});
});
