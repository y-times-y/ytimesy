import { expect, it } from "vitest";
import { devKeyFile, legacyDevKeyFile } from "./dev-key-file";

it("keeps the development keys in the person's own home folder, outside any checkout", () => {
	expect(devKeyFile({ env: {}, home: "/Users/ada" })).toBe(
		"/Users/ada/.ytimesy-dev/desktop-dev-keys.json",
	);
});

it("lets an environment variable name the key file", () => {
	expect(
		devKeyFile({
			env: { YTIMESY_DEV_KEY_FILE: "/tmp/keys.json" },
			home: "/Users/ada",
		}),
	).toBe("/tmp/keys.json");
	expect(devKeyFile({ env: { YTIMESY_DEV_KEY_FILE: "  " }, home: "/h" })).toBe(
		"/h/.ytimesy-dev/desktop-dev-keys.json",
	);
});

it("knows the older place, inside the checkout's build folder, to move keys out of", () => {
	expect(legacyDevKeyFile("/work/repo")).toBe(
		"/work/repo/.ytimesy/desktop-dev-keys.json",
	);
});
