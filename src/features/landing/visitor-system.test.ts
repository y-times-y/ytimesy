import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { VISITOR_BOOT_SCRIPT, visitorSystem } from "./visitor-system";

const MAC =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";

it.each([
	["mac", MAC, 0],
	["ios", MAC, 5],
	[
		"ios",
		"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1",
		5,
	],
	[
		"android",
		"Mozilla/5.0 (Linux; Android 15; Pixel 8) Chrome/143.0 Mobile Safari/537.36",
		5,
	],
	[
		"other",
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0 Safari/537.36",
		10,
	],
	["other", "Mozilla/5.0 (X11; Linux x86_64) Chrome/143.0 Safari/537.36", 0],
])("%s", (system, userAgent, maxTouchPoints) => {
	expect(visitorSystem(userAgent, maxTouchPoints)).toBe(system);
	// The script before the first paint says the same.
	const document = {
		documentElement: { dataset: {} as Record<string, string> },
	};
	new Function("navigator", "document", VISITOR_BOOT_SCRIPT)(
		{ userAgent, maxTouchPoints },
		document,
	);
	expect(document.documentElement.dataset.visitor).toBe(system);
});

it("the script runs in the page's head", () => {
	const root = readFileSync(
		new URL("../../routes/__root.tsx", import.meta.url),
		"utf8",
	);
	expect(root.indexOf("__html: VISITOR_BOOT_SCRIPT")).toBeGreaterThan(0);
	expect(root.indexOf("__html: VISITOR_BOOT_SCRIPT")).toBeLessThan(
		root.indexOf("</head>"),
	);
});
