import { describe, expect, it } from "vitest";
import { accountUsesCloud, settingsNavItems } from "./workspace-settings";

describe("an account that uses the cloud", () => {
	it("always does outside local-only mode", () => {
		expect(accountUsesCloud({ localOnly: false, projects: [] })).toBe(true);
	});
	it("does not in local-only mode with only projects of this computer", () => {
		expect(
			accountUsesCloud({
				localOnly: true,
				projects: [{ id: "local-902a32876a2c7ac5" }],
			}),
		).toBe(false);
		expect(accountUsesCloud({ localOnly: true, projects: [] })).toBe(false);
	});
	it("does in local-only mode once a project is held by the server", () => {
		expect(
			accountUsesCloud({
				localOnly: true,
				projects: [{ id: "local-902a32876a2c7ac5" }, { id: "8b1c" }],
			}),
		).toBe(true);
	});
});

describe("the settings navigation", () => {
	const ids = (usesCloud?: boolean) =>
		settingsNavItems(usesCloud === undefined ? {} : { usesCloud }).map(
			(item) => item.id,
		);
	it("lists Referral by default and for a cloud account", () => {
		expect(ids()).toContain("referral");
		expect(ids(true)).toContain("referral");
	});
	it("leaves Referral out without the cloud, and keeps Usage (plan usage lives there)", () => {
		expect(ids(false)).not.toContain("referral");
		expect(ids(false)).toContain("usage");
	});
});
