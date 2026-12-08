import { describe, expect, it } from "vitest";
import { parseSealedMessage } from "./sealed-message";

const bytes = (value: unknown) =>
	new TextEncoder().encode(JSON.stringify(value));

describe("sealed message", () => {
	it("reads a message with its route", () => {
		expect(
			parseSealedMessage(
				bytes({ v: 1, text: "hi", modelId: "local:anthropic:x" }),
			),
		).toEqual({ v: 1, text: "hi", modelId: "local:anthropic:x" });
	});
	it("refuses anything else", () => {
		expect(parseSealedMessage(bytes({ v: 2, text: "hi", modelId: "m" }))).toBe(
			null,
		);
		expect(parseSealedMessage(bytes({ v: 1, text: "  ", modelId: "m" }))).toBe(
			null,
		);
		expect(
			parseSealedMessage(bytes({ v: 1, text: "a", modelId: "m", extra: 1 })),
		).toBe(null);
		expect(parseSealedMessage(new TextEncoder().encode("not json"))).toBe(null);
	});
});
