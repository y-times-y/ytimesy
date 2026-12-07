import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/**
 * A lint for the desktop's windows, run with the desktop's tests (CI too).
 * Long-running chats need their page's timers on time while the window is
 * hidden or minimised: Chromium's background throttling holds them to one
 * wake-up a minute, and the chat's live connection, pings and progress stall
 * (see main.ts). Every window must turn it off, and nothing may turn it back
 * on.
 */
const SOURCE = path.dirname(fileURLToPath(import.meta.url));

function sources(dir: string): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return sources(full);
		return /\.(ts|tsx|mts|cts)$/.test(entry.name) &&
			!/\.test\.[cm]?tsx?$/.test(entry.name)
			? [full]
			: [];
	});
}

/** The text of `new BrowserWindow(...)`'s argument, by bracket matching. */
export function browserWindowOptions(code: string) {
	const found: string[] = [];
	const pattern = /new\s+BrowserWindow\s*\(/g;
	for (let match = pattern.exec(code); match; match = pattern.exec(code)) {
		let depth = 1;
		let end = match.index + match[0].length;
		while (end < code.length && depth > 0) {
			if (code[end] === "(") depth++;
			if (code[end] === ")") depth--;
			end++;
		}
		found.push(code.slice(match.index + match[0].length, end - 1));
	}
	return found;
}

export function windowLintProblems(file: string, code: string) {
	const problems: string[] = [];
	for (const options of browserWindowOptions(code))
		if (!/backgroundThrottling\s*:\s*false/.test(options))
			problems.push(
				`${file}: a BrowserWindow without webPreferences.backgroundThrottling: false`,
			);
	if (/backgroundThrottling\s*:\s*true/.test(code))
		problems.push(`${file}: backgroundThrottling turned on`);
	if (/setBackgroundThrottling\s*\(\s*true/.test(code))
		problems.push(`${file}: setBackgroundThrottling(true)`);
	return problems;
}

it("keeps background throttling off in every window of the desktop app", () => {
	const files = sources(SOURCE);
	expect(files.length).toBeGreaterThan(3);
	const problems = files.flatMap((file) =>
		windowLintProblems(
			path.relative(SOURCE, file),
			fs.readFileSync(file, "utf8"),
		),
	);
	expect(problems).toEqual([]);
	// The app does make windows: the lint is looking at real code.
	expect(
		files.some(
			(file) => browserWindowOptions(fs.readFileSync(file, "utf8")).length > 0,
		),
	).toBe(true);
});

it("catches a window that leaves throttling on", () => {
	expect(
		windowLintProblems(
			"x.ts",
			"const w = new BrowserWindow({ width: 1, webPreferences: { sandbox: true } });",
		),
	).toHaveLength(1);
	expect(
		windowLintProblems(
			"x.ts",
			"new BrowserWindow({ webPreferences: { backgroundThrottling: false } })",
		),
	).toEqual([]);
	expect(
		windowLintProblems("x.ts", "win.webContents.setBackgroundThrottling(true)"),
	).toHaveLength(1);
});
