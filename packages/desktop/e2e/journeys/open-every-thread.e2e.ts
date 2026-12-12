import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

test("a person opens each thread in the list: no error screen, and the page reports no problem", () =>
	journey(
		context,
		"open-every-thread",
		async (app) => {
			const project = await app.addProjectFromFolder();
			const first = await app.startChat("Explain the build");
			await app.waitForReply(first.chatId, "Explain the build");
			const second = await app.startChat("Add a changelog");
			await app.waitForReply(second.chatId, "Add a changelog");
			await app.importSessions(1);
			await app.reload();

			const listed = Object.values(await app.sidebarGroups()).flat();
			const superAgents = (await app.superAgentRows()).filter(
				(row) => row.projectId === project.id,
			);
			// Both chats, the imported session, and the project's Super agent.
			expect(listed).toEqual(
				expect.arrayContaining([first.chatId, second.chatId]),
			);
			expect(listed.length).toBeGreaterThanOrEqual(3);
			// What the page reported before this point (a page load) is not what this journey checks.
			const reportedBefore = app.rendererReports().length;
			const problems: string[] = [];
			for (const chatId of listed) {
				await app.openThread(chatId);
				const screen = await app.errorScreen();
				if (screen) problems.push(`${chatId}: ${screen}`);
			}
			for (const row of superAgents) {
				await app.openSuperAgent(project.id);
				const screen = await app.errorScreen();
				if (screen) problems.push(`Super agent ${row.chatId}: ${screen}`);
			}
			expect(problems).toEqual([]);
			expect(app.rendererReports().slice(reportedBefore)).toEqual([]);
		},
		{
			repos: ["shop-app"],
			sessions: [
				{
					id: "open-every-thread-1",
					repo: "shop-app",
					firstMessage: "Speed up the tests",
				},
			],
		},
	));
