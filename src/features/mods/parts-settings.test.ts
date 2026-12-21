import { expect, it } from "vitest";
import { partOptionLabel } from "./parts-settings";

it("shows the name once when the part and the mod share it", () => {
	expect(partOptionLabel("Focus list", "Focus list")).toBe("Focus list");
	expect(partOptionLabel("Thread list", "Focus list")).toBe(
		"Thread list (Focus list)",
	);
});
