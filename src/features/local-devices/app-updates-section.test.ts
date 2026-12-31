import fs from "node:fs";
import { expect, it } from "vitest";
import { desktopVersionLine } from "#/domain/desktop-version";

it("writes the version, channel and build as one copyable line", () => {
	expect(
		desktopVersionLine({
			version: "0.2.0-beta.1",
			channel: "beta",
			commit: "a1b2c3d",
		}),
	).toBe("0.2.0-beta.1 (early access, a1b2c3d)");
});

it("shows the version row even where the app does not update itself, and offers a download for an unsigned build", () => {
	const source = fs.readFileSync(
		"src/features/local-devices/app-updates-section.tsx",
		"utf8",
	);
	// "About" when there are no updates, "App updates" otherwise.
	expect(source).toContain('live ? "App updates" : "About"');
	expect(source).toContain("data-copy-version");
	expect(source).toContain('live.kind === "manual"');
	expect(source).toContain("Updates need a signed build");
});
