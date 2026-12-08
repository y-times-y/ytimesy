import { describe, expect, it } from "vitest";
import {
	pendingMigrations,
	pendingMigrationsMessage,
} from "./pending-migrations";

describe("pendingMigrations", () => {
	it("lists the files whose version the database has not recorded, in order", () => {
		expect(
			pendingMigrations(
				[
					"20261205020000_chat_creation_rate.sql",
					"20261121200000_local_devices.sql",
					"20261209000000_local_device_computer_key.sql",
					"README.md",
				],
				["20261121200000"],
			),
		).toEqual([
			"20261205020000_chat_creation_rate.sql",
			"20261209000000_local_device_computer_key.sql",
		]);
	});
	it("lists nothing when every version is recorded", () => {
		expect(
			pendingMigrations(
				["20261121200000_local_devices.sql"],
				["20261121200000"],
			),
		).toEqual([]);
	});
	it("says how to apply them to the development database only", () => {
		const message = pendingMigrationsMessage(["20261205020000_x.sql"]);
		expect(message).toContain("20261205020000_x.sql");
		expect(message).toContain("never production");
		expect(message).toContain("YTIMESY_DEV_SKIP_MIGRATION_CHECK=1");
	});
});
