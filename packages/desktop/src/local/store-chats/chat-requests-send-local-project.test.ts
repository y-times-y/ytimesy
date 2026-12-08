import { expect, it } from "vitest";
import { parseChatsRequest } from "./chat-requests.ts";

const CHAT = "11111111-1111-4111-8111-111111111111";
const TURN = "22222222-2222-4222-8222-222222222222";

const send = (projectId: string) =>
	parseChatsRequest({
		op: "send",
		chatId: CHAT,
		clientTurnId: TURN,
		text: "hello",
		modelId: "local/anthropic/claude-sonnet-5-5",
		newChat: { projectId, folder: "/work/shop-app" },
	});

it("takes the first message of a new chat in a project of the server (a uuid)", () => {
	expect(send("33333333-3333-4333-8333-333333333333")).toMatchObject({
		op: "send",
		newChat: { projectId: "33333333-3333-4333-8333-333333333333" },
	});
});

it("takes the first message of a new chat in a project of this computer (a local id)", () => {
	expect(send("local-0123456789abcdef")).toMatchObject({
		op: "send",
		newChat: { projectId: "local-0123456789abcdef", folder: "/work/shop-app" },
	});
});

it("refuses a project id that is neither", () => {
	expect(send("not-a-project")).toBeNull();
	expect(send("local-xyz")).toBeNull();
	expect(send("local-0123456789abcdef0")).toBeNull();
});
