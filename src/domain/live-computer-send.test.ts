import { describe, expect, it } from "vitest";
import {
	computerAttachmentRefusal,
	TEXT_ONLY_LINE,
} from "./live-computer-send";

describe("files for a chat on a computer the browser lists live", () => {
	it("are refused with one plain line when attached, in a browser", () => {
		expect(
			computerAttachmentRefusal({ desktopApp: false, toLiveComputer: true }),
		).toBe(TEXT_ONLY_LINE);
		expect(TEXT_ONLY_LINE.split("\n")).toHaveLength(1);
	});
	it("are not refused in the desktop app, nor for a chat that does not go through the relay", () => {
		expect(
			computerAttachmentRefusal({ desktopApp: true, toLiveComputer: true }),
		).toBeNull();
		expect(
			computerAttachmentRefusal({ desktopApp: false, toLiveComputer: false }),
		).toBeNull();
	});
});
