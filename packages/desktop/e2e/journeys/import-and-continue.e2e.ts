import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

test("a person imports a coding session from this computer and continues it", () =>
	journey(
		context,
		"import-and-continue",
		async (app) => {
			await app.importSessions(1);
			const chats = await app.chats();
			const imported = chats.find((chat) =>
				chat.title?.includes("Fix the flaky login test"),
			);
			expect(imported, `imported chats: ${JSON.stringify(chats)}`).toBeTruthy();
			const chatId = imported?.id as string;

			// It is in the list like any chat; opening it shows its history.
			await app.openThread(chatId);
			const before = await app.history();
			expect(before[0]?.text).toContain("Fix the flaky login test");
			expect(before.some((m) => m.role === "assistant")).toBe(true);

			// They continue it on this computer with a model of their key.
			await app.pickModel(0);
			await app.send("Now run it ten times");
			await app.waitForReply(chatId, "Now run it ten times");
			expect(await app.path()).toBe(`/thread/${chatId}`);
			const after = await app.history();
			expect(after.slice(0, before.length)).toEqual(before);
			expect(after.at(-1)?.text).toContain("Echo: Now run it ten times");
			// Still one chat for the session.
			expect(
				(await app.chats()).filter((chat) => chat.id === chatId),
			).toHaveLength(1);
		},
		{
			repos: ["web-app"],
			sessions: [
				{
					id: "import-and-continue-1",
					repo: "web-app",
					firstMessage: "Fix the flaky login test",
				},
			],
		},
	));
