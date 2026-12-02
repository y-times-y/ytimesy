import { expect, it } from "vitest";
import { failureDetail } from "./failure-detail";

it("keeps the class and a short message", () => {
	expect(failureDetail(new TypeError("Invalid URL string."))).toEqual({
		name: "TypeError",
		message: "Invalid URL string.",
	});
});

it("removes URLs and long tokens", () => {
	const detail = failureDetail(
		new Error(
			"connect failed postgres://user:secret@host:5432/db with key abcdefghijklmnopqrstuvwxyzABCDEF0123456789",
		),
	);
	expect(detail.message).toBe("connect failed [url] with key [token]");
});

it("caps the length and handles non-errors", () => {
	expect(failureDetail(new Error("x ".repeat(200))).message.length).toBe(160);
	expect(failureDetail(undefined)).toEqual({ name: "undefined", message: "" });
});
