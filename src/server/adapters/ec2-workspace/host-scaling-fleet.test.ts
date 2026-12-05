import { describe, expect, it } from "vitest";
import { fleetFromHealth } from "./host-scaling-live";

const health = (capacity: number, freeSlots: number) => ({
	ok: true as const,
	version: "1",
	workspaces: capacity - freeSlots,
	capacity,
	freeSlots,
	runtime: "runsc" as const,
});

describe("the fleet reading the burst rule decides on", () => {
	it("sums the hosts that answered", () => {
		expect(
			fleetFromHealth([
				{ host: "a", health: health(80, 10) },
				{ host: "b", health: health(80, 70) },
				{ host: "c", health: null },
			]),
		).toEqual({ hosts: 2, capacity: 160, freeSlots: 80 });
	});

	it("is unknown, not an empty fleet, when no host answered: a blind origin must not order hosts", () => {
		// 2026-12-05: the AWS origin could not reach any host (TLS handshake failure on the two level host names),
		// read 0 free slots and ordered a host on every burst until the group sat at its maximum of 8.
		expect(
			fleetFromHealth([
				{ host: "a", health: null },
				{ host: "b", health: null },
			]),
		).toBeNull();
		expect(fleetFromHealth([])).toBeNull();
		expect(fleetFromHealth(null)).toBeNull();
	});
});
