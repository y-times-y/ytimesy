import { expect, it } from "vitest";
import { startingTurnLabel } from "./turn-phase";

it("says what the server knows: the workspace is being prepared, else the message is being read", () => {
	expect(startingTurnLabel("workspace")).toBe("Preparing your workspace…");
	expect(startingTurnLabel(undefined)).toBe("Reading your message…");
});
