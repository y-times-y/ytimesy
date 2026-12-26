import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const src = join(__dirname, "../src");
const files = globSync("**/*.{ts,tsx}", { cwd: src }).map((file) => ({
	file,
	code: readFileSync(join(src, file), "utf8"),
}));

it("never lets React drop a render that a list has already taken in", () => {
	// The list keeps the dropped render's rows, then closes the app drawing the
	// ones before it.
	const deferring = files.filter(({ code }) =>
		/import[^;]*\b(useDeferredValue|useTransition|startTransition)\b[^;]*from "react"/.test(
			code,
		),
	);
	expect(files.length).toBeGreaterThan(20);
	expect(deferring.map(({ file }) => file)).toEqual([]);
});

it("never throttles a list's scroll events", () => {
	// Android drops the last one too, and the list draws rows where it was.
	const throttled = files.filter(({ code }) =>
		code.includes("scrollEventThrottle"),
	);
	expect(throttled.map(({ file }) => file)).toEqual([]);
});
