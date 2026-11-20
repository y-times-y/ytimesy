import { expect, it } from "vitest";
import { mergePath, shellPathFromOutput } from "./shell-path.ts";

it("reads the PATH between the markers, ignoring shell noise", () => {
	expect(
		shellPathFromOutput(
			"Welcome!\n__YTIMESY_PATH__/opt/homebrew/bin:/usr/bin__YTIMESY_PATH__",
		),
	).toBe("/opt/homebrew/bin:/usr/bin");
	expect(shellPathFromOutput("no markers")).toBeNull();
});

it("puts the shell's entries first and keeps ours, once each", () => {
	expect(mergePath("/usr/bin:/bin", "/opt/homebrew/bin:/usr/bin", ":")).toBe(
		"/opt/homebrew/bin:/usr/bin:/bin",
	);
	expect(mergePath("/usr/bin", null, ":")).toBe("/usr/bin");
});
