import fs from "node:fs";
import { expect, it } from "vitest";

const source = fs.readFileSync(
	"src/features/sessions/session-launcher.tsx",
	"utf8",
);

it("an open chat that runs on a computer never shows its project's cloud setup card", () => {
	// The project context hides the cloud setup status when `onComputer` is set;
	// that must hold for an open chat (follow-up layout) on a computer too, not only a new-chat draft.
	expect(source).toMatch(
		/followUpLayout &&\s*\(ranLocally \|\|\s*placement\.data\?\.place === "device" \|\|\s*sideOnComputer\)/,
	);
});
