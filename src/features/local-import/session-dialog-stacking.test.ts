import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) =>
	readFileSync(new URL(path, import.meta.url), "utf8");
const zIndex = (css: string, selector: string) =>
	Number(
		new RegExp(
			`${selector.replace(".", "\\.")}\\s*\\{[^}]*?z-index:\\s*(\\d+)`,
		).exec(css)?.[1],
	);

// Settings > Coding sessions > Browse opens this dialog from inside the
// Settings overlay (a plain fixed layer, not a Radix dialog): the dialog is
// portaled to the page, so it must stack above that overlay or it opens
// behind it and Browse looks dead.
it("the Continue a session dialog stacks above the Settings overlay", () => {
	const settings = zIndex(read("../../styles.css"), ".settings-overlay");
	const list = read("./agent-session-list.css");
	expect(settings).toBeGreaterThan(0);
	expect(zIndex(list, ".agent-session-dialog-overlay")).toBeGreaterThan(
		settings,
	);
	expect(zIndex(list, ".agent-session-dialog")).toBeGreaterThan(
		zIndex(list, ".agent-session-dialog-overlay"),
	);
});
