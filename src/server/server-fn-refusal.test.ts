import { expect, it } from "vitest";
import { z } from "zod";
import { serverFnRefusal } from "./server-fn-refusal";

const refused = async (error: unknown) => {
	const answer = serverFnRefusal(error);
	if (!(answer instanceof Response)) return answer;
	return [answer.status, await answer.text()];
};

it("refuses a computer-only project id in plain words", async () => {
	const { error } = z
		.object({ projectId: z.uuid() })
		.safeParse({ projectId: "local-9fb17bc19d8b32a9" });
	expect(await refused(error)).toEqual([404, "Project is not available."]);
});

it("refuses other unreadable input without the validator's text", async () => {
	const { error } = z.object({ size: z.enum(["a"]) }).safeParse({ size: "b" });
	expect(await refused(error)).toEqual([400, "This request is not valid."]);
	const database = Object.assign(
		new Error('invalid input syntax for type uuid: "local-1"'),
		{ code: "22P02" },
	);
	expect(await refused(database)).toEqual([400, "This request is not valid."]);
	expect(await refused(new Error("Failed query", { cause: database }))).toEqual(
		[400, "This request is not valid."],
	);
});

it("passes everything else unchanged", async () => {
	const reason = new Error("Secret is not available.");
	expect(await refused(reason)).toBe(reason);
	const response = new Response("Sign in required", { status: 401 });
	expect(serverFnRefusal(response)).toBe(response);
	expect(serverFnRefusal(undefined)).toBeUndefined();
});
