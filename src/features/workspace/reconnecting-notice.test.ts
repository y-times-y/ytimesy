import fs from "node:fs";
import { expect, it } from "vitest";

it("the top-right note never shows a Reload: the bottom-right card is the web's one", () => {
	const source = fs.readFileSync(
		"src/features/workspace/reconnecting-notice.tsx",
		"utf8",
	);
	expect(source).toMatch(/notice\.kind === "update"\) return desktopNote/);
	expect(source).not.toMatch(/window\.location\.reload/);
});
