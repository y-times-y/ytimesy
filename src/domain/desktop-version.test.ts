import { describe, expect, it } from "vitest";
import {
	atLeast,
	desktopVersionPolicy,
	isDesktopVersion,
	parseDesktopVersionPolicy,
	requiredDesktopUpdate,
} from "./desktop-version";

describe("desktop versions", () => {
	it("accepts x.y.z with an optional pre-release and nothing else", () => {
		for (const ok of ["0.2.0", "1.10.3", "0.2.0-beta.1", "2.0.0-rc.2"])
			expect(isDesktopVersion(ok), ok).toBe(true);
		for (const bad of ["", "1", "1.2", "v1.2.3", "1.2.3.4", "1.2.x", "a.b.c"])
			expect(isDesktopVersion(bad), bad).toBe(false);
	});

	it("compares x.y.z numerically and counts a pre-release as its x.y.z", () => {
		expect(atLeast("0.10.0", "0.9.9")).toBe(true);
		expect(atLeast("0.2.0-beta.1", "0.2.0")).toBe(true);
		expect(atLeast("0.1.9", "0.2.0")).toBe(false);
		expect(atLeast("1.0.0", "1.0.0")).toBe(true);
	});

	it("reads the policy from settings and ignores what is not a version", () => {
		expect(desktopVersionPolicy({})).toEqual({
			minDesktopVersion: null,
			latestStable: null,
			latestBeta: null,
		});
		expect(
			desktopVersionPolicy({
				YTIMESY_DESKTOP_MIN_VERSION: " 0.2.0 ",
				YTIMESY_DESKTOP_LATEST_STABLE: "0.2.0",
				YTIMESY_DESKTOP_LATEST_BETA: "0.3.0-beta.1",
			}),
		).toEqual({
			minDesktopVersion: "0.2.0",
			latestStable: "0.2.0",
			latestBeta: "0.3.0-beta.1",
		});
		expect(
			desktopVersionPolicy({ YTIMESY_DESKTOP_MIN_VERSION: "soon" })
				.minDesktopVersion,
		).toBeNull();
	});

	it("reads a policy from the wire and treats anything unreadable as no policy", () => {
		expect(parseDesktopVersionPolicy(null).minDesktopVersion).toBeNull();
		expect(parseDesktopVersionPolicy("x").minDesktopVersion).toBeNull();
		expect(
			parseDesktopVersionPolicy({
				build: "abc",
				minDesktopVersion: "0.2.0",
				latestStable: 7,
			}),
		).toEqual({
			minDesktopVersion: "0.2.0",
			latestStable: null,
			latestBeta: null,
		});
	});

	it("requires an update only below a minimum, and never without one", () => {
		const none = {
			minDesktopVersion: null,
			latestStable: null,
			latestBeta: null,
		};
		expect(requiredDesktopUpdate("0.1.0", none, "stable")).toBeNull();
		const policy = {
			minDesktopVersion: "0.2.0",
			latestStable: "0.2.1",
			latestBeta: "0.3.0-beta.1",
		};
		expect(requiredDesktopUpdate("0.2.0", policy, "stable")).toBeNull();
		expect(requiredDesktopUpdate("0.1.5", policy, "stable")).toEqual({
			minimum: "0.2.0",
			latest: "0.2.1",
		});
		expect(requiredDesktopUpdate("0.1.5", policy, "beta")).toEqual({
			minimum: "0.2.0",
			latest: "0.3.0-beta.1",
		});
		// No named latest: the minimum itself is what to install.
		expect(
			requiredDesktopUpdate(
				"0.1.0",
				{ minDesktopVersion: "0.2.0", latestStable: null, latestBeta: null },
				"stable",
			),
		).toEqual({ minimum: "0.2.0", latest: "0.2.0" });
	});
});
