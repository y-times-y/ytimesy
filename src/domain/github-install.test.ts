import { expect, it } from "vitest";
import {
	afterInstall,
	installAddress,
	isInstallReturn,
} from "./github-install";

it("after installing, everyone goes back to where they started", () => {
	expect(afterInstall("web", true)).toBe("/?addProject=1");
	expect(afterInstall(null, true)).toBe("/?addProject=1");
	expect(afterInstall("app", false)).toBe("ytimesy://github?installed=1");
	expect(afterInstall("desktop", true)).toBe("/github-connected?from=desktop");
	// Never the front page: it says nothing about what just happened.
	for (const state of [null, "web", "https://evil.example"])
		expect(afterInstall(state, false)).toBe("/github-connected");
});

it("the install link says who asked, and GitHub's return is recognised", () => {
	expect(
		installAddress("https://github.com/apps/y/installations/new", "app"),
	).toBe("https://github.com/apps/y/installations/new?state=app");
	const q = (text: string) => isInstallReturn(new URLSearchParams(text));
	expect(q("installation_id=1&setup_action=install")).toBe(true);
	expect(q("setup_action=request")).toBe(true);
	expect(q("addProject=1")).toBe(false);
});
