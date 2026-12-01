import { describe, expect, it } from "vitest";
import {
	capabilitiesFromState,
	capabilityModels,
	parseDeviceCapabilities,
} from "./local-capabilities";

describe("logins found on a computer", () => {
	it("reports provider ids of logins found but not in use, and never a model", () => {
		const reported = capabilitiesFromState({
			providers: ["claude-code"],
			detected: ["codex", "xai", "claude-code"],
			folders: [],
		});
		// A provider already in use is not "found" any more.
		expect(reported.detected).toEqual(["codex", "xai"]);
		expect(
			capabilityModels(reported).every((m) => m.provider === "claude-code"),
		).toBe(true);
		expect(parseDeviceCapabilities(reported)).toEqual(reported);
	});

	it("leaves the field out when nothing was found", () => {
		expect(
			"detected" in capabilitiesFromState({ providers: [], folders: [] }),
		).toBe(false);
	});
});
