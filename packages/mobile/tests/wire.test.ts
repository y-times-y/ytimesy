import { createPlugin, fromJSON, type SerovalNode, toCrossJSON } from "seroval";
import { describe, expect, it } from "vitest";
import { appleRefusal, decodeAnswer, encodeCall, refusalText, sessionCookieFrom } from "@/lib/wire";

/** The router's own error plugin, as the server registers it. */
const ServerError = createPlugin<Error, { message: SerovalNode }>({
	tag: "$TSR/Error",
	test: (value) => value instanceof Error,
	parse: { sync: (value, ctx) => ({ message: ctx.parse(value.message) }) },
	serialize: () => "",
	deserialize: () => new Error(),
});
/** What the server writes: seroval's cross form, not its plain JSON form. */
const answer = (value: unknown) =>
	JSON.stringify(toCrossJSON(value, { refs: new Map(), plugins: [ServerError] }));

describe("server function wire", () => {
	it("reads a list of rows the server wrote", () => {
		const rows = [
			{ id: "a", title: "One", waitingOn: null },
			{ id: "b", title: 'Say "hi"\n', waitingOn: "push" },
		];
		expect(decodeAnswer(answer({ result: rows, error: undefined, context: {} }))).toEqual(rows);
	});

	it("reads the same object used twice", () => {
		const level = { id: "low" };
		expect(decodeAnswer(answer({ result: { a: level, b: level } }))).toEqual({ a: level, b: level });
	});

	it("throws the function's error", () => {
		expect(() => decodeAnswer(answer({ result: undefined, error: new Error("Sign in required") }))).toThrow("Sign in required");
	});

	it("throws an error that is the whole answer", () => {
		expect(() => decodeAnswer(answer(new Error("Database is busy")))).toThrow("Database is busy");
	});

	it("writes a payload the server's fromJSON reads", async () => {
		const data = { projectId: "p", before: undefined, n: 1 };
		expect(fromJSON(JSON.parse(await encodeCall(data)))).toEqual({ data });
	});

	it("finds the session cookie among others", () => {
		expect(sessionCookieFrom("a=1; Path=/, __Secure-better-auth.session_token=x.y%3D; Path=/; HttpOnly")).toBe("__Secure-better-auth.session_token=x.y%3D");
		expect(sessionCookieFrom("better-auth.session_token=; Max-Age=0")).toBeNull();
	});

	it("says what a refused request said, and never shows a page's source", () => {
		expect(refusalText('{"error":"Not found"}')).toBe("Not found");
		expect(refusalText("Connect GitHub to choose repositories.")).toBe("Connect GitHub to choose repositories.");
		for (const silent of ["", "<!doctype html><p>Bad gateway", '{"ok":false}', "null", "x".repeat(301)]) expect(refusalText(silent)).toBeNull();
	});
});

describe("a refused Apple sign-in", () => {
	it("says so when the email already has an account", () => {
		expect(appleRefusal('{"message":"account not linked","code":"OAUTH_LINK_ERROR"}')).toBe(
			"That email already has an account. Sign in the way you did before.",
		);
	});

	it("never shows the server's own words otherwise", () => {
		for (const text of ['{"message":"Provider not found"}', "<html>", ""])
			expect(appleRefusal(text)).toBe("Apple sign-in did not finish. Try again.");
	});
});
