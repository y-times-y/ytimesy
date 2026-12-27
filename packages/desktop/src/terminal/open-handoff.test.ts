import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { watchBrowserRequests, writeBrowserHelper } from "./open-handoff.ts";

const stops: (() => void)[] = [];
afterEach(() => {
	for (const stop of stops.splice(0)) stop();
});

const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), "open-handoff-"));
const until = async (ok: () => boolean) => {
	for (let i = 0; i < 100 && !ok(); i++)
		await new Promise((resolve) => setTimeout(resolve, 50));
};

// The helper is a shell script: a Windows terminal gets no $BROWSER (shell.ts).
const posix = it.skipIf(process.platform === "win32");

posix(
	"a program that runs $BROWSER <address> reaches the app with the exact address, once each",
	async () => {
		const dir = folder();
		const helper = writeBrowserHelper(dir);
		const got: string[] = [];
		stops.push(watchBrowserRequests(dir, (url) => got.push(url)));
		// Without PATH: the helper must not depend on the shell's environment.
		const url =
			"https://www.npmjs.com/auth/cli/9a480f33-6f69-47d5-984a-b7528b4041ad?a=1&b=2";
		execFileSync(helper, [url], { env: {} });
		execFileSync(helper, ["https://example.com/second"], { env: {} });
		await until(() => got.length >= 2);
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(got.sort()).toEqual([url, "https://example.com/second"].sort());
	},
);

posix("delivers a request made before the app started watching", () => {
	const dir = folder();
	const helper = writeBrowserHelper(dir);
	execFileSync(helper, ["https://example.com/early"], { env: {} });
	const got: string[] = [];
	stops.push(watchBrowserRequests(dir, (url) => got.push(url)));
	expect(got).toEqual(["https://example.com/early"]);
});
