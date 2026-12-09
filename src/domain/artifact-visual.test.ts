import { describe, expect, it } from "vitest";
import {
	compactNumber,
	labelEvery,
	labelledPoints,
	parseDelta,
	statusColumns,
	statusTone,
	valueFormat,
} from "./artifact-visual";

describe("statusTone", () => {
	it("maps status words to a tone", () => {
		expect(statusTone("Done")).toBe("success");
		expect(statusTone("merged")).toBe("success");
		expect(statusTone("Failed")).toBe("danger");
		expect(statusTone("Needs you")).toBe("attention");
		expect(statusTone("Running")).toBe("info");
		expect(statusTone("in_progress")).toBe("info");
		expect(statusTone("Queued")).toBe("neutral");
		expect(statusTone("closed")).toBe("neutral");
		expect(statusTone("Needs decision")).toBe("attention");
		expect(statusTone("Waiting on legal")).toBe("attention");
		expect(statusTone("Blocked by CI")).toBe("danger");
		expect(
			statusTone("Needs a very long explanation that is plainly a sentence"),
		).toBeNull();
	});
	it("is null for anything else", () => {
		expect(statusTone("Checkout validation")).toBeNull();
		expect(statusTone("")).toBeNull();
		expect(statusTone(4.2)).toBeNull();
		expect(statusTone(null)).toBeNull();
	});
});

describe("statusColumns", () => {
	const rows = [
		["a", "Done", 1, "long note"],
		["b", "Failed", 2, "Merged"],
		["c", "Running", 3, null],
		["d", "Needs you", 4, ""],
	];
	it("flags only the status column", () => {
		expect(statusColumns(["T", "State", "N", "Notes"], rows)).toEqual([
			false,
			true,
			false,
			false,
		]);
	});
	it("needs most cells to be statuses", () => {
		expect(
			statusColumns(["x"], [["open the door"], ["open"], ["note"], ["other"]]),
		).toEqual([false]);
	});
});

describe("parseDelta", () => {
	it("reads direction and strips the sign", () => {
		expect(parseDelta("+18%")).toEqual({ tone: "up", text: "18%" });
		expect(parseDelta("-4%")).toEqual({ tone: "down", text: "4%" });
		expect(parseDelta("+$310")).toEqual({ tone: "up", text: "$310" });
		expect(parseDelta("flat")).toEqual({ tone: "flat", text: "flat" });
	});
});

describe("number formats", () => {
	it("compacts", () => {
		expect(compactNumber(950)).toBe("950");
		expect(compactNumber(1200)).toBe("1.2K");
		expect(compactNumber(4.25)).toBe("4.25");
	});
	it("writes money and percent from the names", () => {
		expect(valueFormat("USD").short(4.2)).toBe("$4.2");
		expect(valueFormat("Cost by option").exact(1240.5)).toBe("$1,240.5");
		expect(valueFormat("Conversion %").short(35)).toBe("35%");
		expect(valueFormat("Views").short(2436)).toBe("2.4K");
		expect(valueFormat("USD").short(-3)).toBe("-$3");
	});
});

describe("labels", () => {
	it("skips labels that would collide", () => {
		expect(labelEvery(["0h", "1h", "2h"], 60)).toBe(1);
		expect(labelEvery(["Checkout", "Billing", "Search", "Docs"], 40)).toBe(2);
	});
	it("labels few bars all, many bars the peak; lines last and peak", () => {
		expect([...labelledPoints("bar", [1, 5, 3], 1)]).toEqual([0, 1, 2]);
		expect([...labelledPoints("bar", [1, 5, 3, 1, 2, 3, 1, 1, 1], 1)]).toEqual([
			1,
		]);
		expect([...labelledPoints("line", [1, 9, 3, 4], 1)].sort()).toEqual([1, 3]);
	});
});
