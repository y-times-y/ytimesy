import { expect, it } from "vitest";
import {
	HYPERDRIVE_CONNECTION_TARGET,
	hyperdriveConnectionLimitProblem,
} from "./hyperdrive-connections";

it("accepts the target on Micro compute with today's other clients", () => {
	expect(
		hyperdriveConnectionLimitProblem({
			limit: HYPERDRIVE_CONNECTION_TARGET,
			maxConnections: 60,
			otherConnections: 15,
		}),
	).toBeNull();
});

it("refuses a limit the database cannot serve, and one below Hyperdrive's minimum", () => {
	expect(
		hyperdriveConnectionLimitProblem({
			limit: 40,
			maxConnections: 60,
			otherConnections: 15,
		}),
	).toMatch(/room for 37/);
	expect(
		hyperdriveConnectionLimitProblem({
			limit: 4,
			maxConnections: 60,
			otherConnections: 0,
		}),
	).toMatch(/at least 5/);
	expect(
		hyperdriveConnectionLimitProblem({
			limit: 7.5,
			maxConnections: 60,
			otherConnections: 0,
		}),
	).toMatch(/whole number/);
});
