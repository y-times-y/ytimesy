import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
	preparedCheckoutPathFromReuse,
	reusePreparedCheckoutCommand,
} from "./clone-project";

let home: string;
const git = (...args: string[]) =>
	execFileSync("git", ["-C", join(home, "web"), ...args], {
		encoding: "utf8",
	}).trim();
const reuse = (fullName: string) =>
	execFileSync(
		"bash",
		["-c", reusePreparedCheckoutCommand("web", null, fullName)],
		{ encoding: "utf8", env: { ...process.env, HOME: home } },
	);

beforeEach(() => {
	home = realpathSync(mkdtempSync(join(tmpdir(), "renamed-checkout-")));
	mkdirSync(join(home, "web"));
	git("init", "-q");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

it("keeps a renamed repository's checkout and points its origin at the new name", () => {
	git("remote", "add", "origin", "https://github.com/me/web.git");
	const output = reuse("me/site");
	expect(preparedCheckoutPathFromReuse(output)).toBe(join(home, "web"));
	expect(git("remote", "get-url", "origin")).toBe(
		"https://github.com/me/site.git",
	);
});

it("leaves an origin that is not on GitHub, and a checkout without one", () => {
	expect(preparedCheckoutPathFromReuse(reuse("me/site"))).toBe(
		join(home, "web"),
	);
	git("remote", "add", "origin", "/srv/mirror.git");
	reuse("me/site");
	expect(git("remote", "get-url", "origin")).toBe("/srv/mirror.git");
});
