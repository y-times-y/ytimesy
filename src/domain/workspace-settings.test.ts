import { describe, expect, it } from "vitest";
import {
	accountDisplayName,
	accountInitials,
	githubConnectionCopy,
	harnessSettingsCopy,
	settingsNavItems,
	settingsSectionFromSearch,
} from "./workspace-settings";

describe("workspace settings", () => {
	it("lists the essential settings sections", () => {
		expect(settingsNavItems().map((item) => item.id)).toEqual([
			"account",
			"chat",
			"privacy",
			"memory",
			"github",
			"import",
			"computer",
			"project",
			"agents",
			"plugins",
			"mcp",
			"usage",
			"referral",
			"archived",
			"support",
		]);
	});

	it("lists Mods only when customization is on for the person", () => {
		const mods = (options: { customization?: boolean }) =>
			settingsNavItems(options).filter((item) => item.id === "mods");
		expect(mods({})).toEqual([]);
		expect(mods({ customization: false })).toEqual([]);
		expect(mods({ customization: true })).toEqual([
			{ id: "mods", label: "Mods" },
		]);
		expect(
			settingsNavItems({ customization: true }).map((item) => item.id),
		).toEqual([
			"account",
			"chat",
			"privacy",
			"memory",
			"github",
			"import",
			"computer",
			"project",
			"agents",
			"plugins",
			"mods",
			"mcp",
			"usage",
			"referral",
			"archived",
			"support",
		]);
	});

	it("derives a display name and initials from the signed-in user", () => {
		expect(
			accountDisplayName({ name: "Het Patel", email: "het@example.test" }),
		).toBe("Het Patel");
		expect(
			accountInitials({ name: "Het Patel", email: "het@example.test" }),
		).toBe("HP");
		expect(accountDisplayName({ name: "  ", email: "het@example.test" })).toBe(
			"het",
		);
	});

	it("does not invent a signed-in harness from a missing account", () => {
		expect(
			harnessSettingsCopy({
				id: "codex",
				account: { status: "disconnected" },
			}),
		).toMatch(/composer/);
		expect(
			harnessSettingsCopy({
				id: "codex",
				account: {
					status: "connected",
					provider: "codex",
					planType: "plus",
					email: "het@openai.test",
				},
			}),
		).toMatch(/het@openai.test/);
		expect(githubConnectionCopy(false)).toMatch(/Connect GitHub/);
	});
});

describe("settingsSectionFromSearch", () => {
	it("opens a known section from ?settings=", () => {
		expect(settingsSectionFromSearch("?settings=import")).toBe("import");
		expect(settingsSectionFromSearch("?chat=1&settings=mcp")).toBe("mcp");
		expect(settingsSectionFromSearch("?settings=nope")).toBeNull();
		expect(settingsSectionFromSearch("")).toBeNull();
	});
});
