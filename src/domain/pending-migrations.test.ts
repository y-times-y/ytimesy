import { describe, expect, it } from "vitest";
import {
	devDatabaseSsl,
	pendingMigrations,
	pendingMigrationsMessage,
} from "./pending-migrations";

describe("devDatabaseSsl", () => {
	it("uses no TLS for a database on this computer and TLS without a pinned certificate for a hosted one", () => {
		expect(devDatabaseSsl("postgres://u:p@127.0.0.1:55432/x")).toBe(false);
		expect(devDatabaseSsl("postgres://u:p@localhost:5432/x")).toBe(false);
		expect(devDatabaseSsl("postgres://u:p@[::1]:5432/x")).toBe(false);
		expect(
			devDatabaseSsl("postgres://u:p@aws-0.pooler.supabase.com:6543/x"),
		).toEqual({ rejectUnauthorized: false });
	});
});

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
