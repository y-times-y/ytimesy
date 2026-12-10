import { describe, expect, it } from "vitest";
import {
	defaultUsageChoice,
	desktopUsageSettingMeta,
} from "./default-usage-choice";

const first = {
	desktop: true,
	regionTier: "notice",
	choice: null,
	block: null,
} as const;

describe("the desktop app's default for usage and crash reports", () => {
	it("is on at the first run, with no question asked", () => {
		expect(defaultUsageChoice(first)).toBe("allowed");
		expect(defaultUsageChoice({ ...first, regionTier: "replay" })).toBe(
			"allowed",
		);
	});

	it("waits for the person where the law asks first (EU, UK and the like)", () => {
		expect(
			defaultUsageChoice({ ...first, regionTier: "analytics" }),
		).toBeNull();
	});

	it("never overrides what the person chose, either way", () => {
		expect(defaultUsageChoice({ ...first, choice: "declined" })).toBeNull();
		expect(defaultUsageChoice({ ...first, choice: "allowed" })).toBeNull();
	});

	it("respects a browser privacy signal", () => {
		expect(defaultUsageChoice({ ...first, block: "do-not-track" })).toBeNull();
		expect(
			defaultUsageChoice({ ...first, block: "global-privacy-control" }),
		).toBeNull();
	});

	it("is for the desktop app only: the website keeps its banner", () => {
		expect(defaultUsageChoice({ ...first, desktop: false })).toBeNull();
	});
});

describe("Settings > Privacy wording for the desktop app", () => {
	it("says it is on by default, and how to turn it off", () => {
		expect(desktopUsageSettingMeta("notice")).toMatch(/on by default/i);
		expect(desktopUsageSettingMeta("notice")).toMatch(/turn it off/i);
	});

	it("says it is off until allowed where the law asks first", () => {
		expect(desktopUsageSettingMeta("analytics")).toMatch(
			/off until you turn it on/i,
		);
	});
});
