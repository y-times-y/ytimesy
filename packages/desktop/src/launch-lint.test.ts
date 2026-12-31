import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

/**
 * What a person waits for at a launch is the first window and its page. Every
 * `await` before the window opens is added to each launch, so the only ones
 * here are a question to the person and a development cookie.
 */
it("the first window waits for nothing that takes time", () => {
	const main = fs.readFileSync(
		path.join(import.meta.dirname, "main.ts"),
		"utf8",
	);
	const start = main.indexOf("const starting = app.whenReady()");
	const window = main.indexOf("createWindow(null);", start);
	expect(start).toBeGreaterThan(0);
	expect(window).toBeGreaterThan(start);
	const awaited = [
		...main.slice(start, window).matchAll(/\bawait\s+([\w.]+)/g),
	].map((match) => match[1]);
	expect(awaited).toEqual([
		"offerMoveToApplications",
		"session.defaultSession.cookies.set",
	]);
});
