import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

// The reported failure: a continued session's turn on Claude Code stopped
// showing as working and the message was gone after opening another chat,
// because listing the turn's tools ended the app's local runner.
test("a continued session on Claude Code answers, and keeps the message across chats", () =>
	journey(
		context,
		"continue-session-claude-code",
		async (app) => {
			await app.importSessions(2);
			const chats = await app.chats();
			const first = chats.find((chat) => chat.title?.includes("flaky login"));
			const other = chats.find((chat) => chat.title?.includes("release notes"));
			expect(first && other, JSON.stringify(chats)).toBeTruthy();
			const chatId = first?.id as string;

			await app.openThread(chatId);
			await app.pickModel(0, "claude-code");
			await app.send("Now run it ten times");
			await app.openThread(other?.id as string);
			await app.openThread(chatId);
			await app.waitForReply(chatId, "Now run it ten times");

			await app.send("And once more");
			await app.openThread(other?.id as string);
			await app.openThread(chatId);
			await app.waitForReply(chatId, "And once more");
			const texts = (await app.history()).map((message) => message.text);
			expect(texts.join("\n")).toContain("Now run it ten times");
			expect(texts.join("\n")).toContain("Echo: And once more");
		},
		{
			repos: ["web-app"],
			claudeCode: true,
			sessions: [
				{
					id: "continue-claude-1",
					repo: "web-app",
					firstMessage: "Fix the flaky login test",
				},
				{
					id: "continue-claude-2",
					repo: "web-app",
					firstMessage: "Write the release notes",
				},
			],
		},
	));
