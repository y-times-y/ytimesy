import { expect, it } from "vitest";
import { ANDROID_BUILD } from "#/domain/android-release";
import { CLAUDE_CODE_NEEDS } from "#/domain/cli-model-requirements";
import { versionBody } from "./version-body";

it("keeps the build and adds the desktop policy, null when unset", () => {
	expect(versionBody("abc123", {})).toEqual({
		build: "abc123",
		androidBuild: ANDROID_BUILD,
		minDesktopVersion: null,
		latestStable: null,
		latestBeta: null,
		claudeCodeNeeds: CLAUDE_CODE_NEEDS,
	});
});

it("names the minimum and the latest of each channel from settings", () => {
	expect(
		versionBody("abc123", {
			YTIMESY_DESKTOP_MIN_VERSION: "0.2.0",
			YTIMESY_DESKTOP_LATEST_STABLE: "0.2.1",
			YTIMESY_DESKTOP_LATEST_BETA: "0.3.0-beta.2",
		}),
	).toEqual({
		build: "abc123",
		androidBuild: ANDROID_BUILD,
		minDesktopVersion: "0.2.0",
		latestStable: "0.2.1",
		latestBeta: "0.3.0-beta.2",
		claudeCodeNeeds: CLAUDE_CODE_NEEDS,
	});
});

it("never echoes a setting that is not a version", () => {
	expect(
		versionBody("abc123", { YTIMESY_DESKTOP_MIN_VERSION: "<script>" })
			.minDesktopVersion,
	).toBeNull();
});
