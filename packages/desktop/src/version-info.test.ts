import { expect, it } from "vitest";
import {
	aboutPanelOptions,
	BUILD_COMMIT,
	isDeveloperIdSignature,
	versionLine,
} from "./version-info";

const info = {
	version: "0.2.0-beta.1",
	channel: "beta" as const,
	commit: "a1b2c3d",
	signed: true,
};

it("says the version, channel and commit in one copyable line", () => {
	expect(versionLine(info)).toBe("0.2.0-beta.1 (early access, a1b2c3d)");
	expect(versionLine({ ...info, channel: "stable", version: "0.2.0" })).toBe(
		"0.2.0 (stable, a1b2c3d)",
	);
	// Without early access nothing says "beta", and nothing claims "stable".
	expect(versionLine({ ...info, channel: "stable" })).toBe(
		"0.2.0 (build 1, a1b2c3d)",
	);
});

it("gives the About panel the version and the build", () => {
	expect(aboutPanelOptions(info)).toEqual({
		applicationName: "ytimesy",
		applicationVersion: "0.2.0-beta.1",
		version: "early access a1b2c3d",
		copyright: "ytimesy",
	});
	expect(aboutPanelOptions({ ...info, channel: "stable" })).toMatchObject({
		applicationVersion: "0.2.0 (build 1)",
		version: "a1b2c3d",
	});
});

it("reads the commit stamped at build time, `dev` from the sources", () => {
	expect(BUILD_COMMIT).toBe("dev");
});

it("knows a Developer ID signature from an ad-hoc or missing one", () => {
	expect(
		isDeveloperIdSignature(
			"Authority=Developer ID Application: Someone (ABCDE12345)\nAuthority=Developer ID Certification Authority",
		),
	).toBe(true);
	expect(
		isDeveloperIdSignature("Signature=adhoc\nTeamIdentifier=not set"),
	).toBe(false);
	expect(isDeveloperIdSignature("code object is not signed at all")).toBe(
		false,
	);
	expect(isDeveloperIdSignature("")).toBe(false);
});
