import fs from "node:fs";
import { expect, it } from "vitest";
import { sessionViewAppliesToOpenChat } from "#/domain/sidebar-chats";

const source = fs.readFileSync(
	"src/features/workspace/workspace-home.tsx",
	"utf8",
);

it("an empty draft view the server answers to Stop is never the open chat's", () => {
	// What the server answers for a chat it holds no record of: no chat id.
	expect(
		sessionViewAppliesToOpenChat({
			openChatId: "chat-1",
			agentSessionId: null,
		}),
	).toBe(false);
	expect(
		sessionViewAppliesToOpenChat({
			openChatId: "chat-1",
			agentSessionId: "chat-1",
		}),
	).toBe(true);
});

it("the page's Stop applies the server's view only when it is the open chat's, else reads the chat again", () => {
	const stop = source.slice(source.indexOf("function stopOpenTurn()"));
	const body = stop.slice(0, stop.indexOf("function copyLastReply"));
	expect(body).toMatch(
		/!chatId \|\|\s*sessionViewAppliesToOpenChat\(\{\s*openChatId: chatId,\s*agentSessionId: next\.agentSessionId,\s*\}\)\s*\? applySessionView\(epoch, next\)\s*: refetchOpenSession\.current\(\)/,
	);
});
