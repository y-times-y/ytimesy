import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

// Archive a Super agent from its sidebar row: the row leaves, its chat is
// kept, Undo brings it back, and nothing makes a new one behind the
// person's back. The project's "+" picks its project with the app's own menu.

async function rowIds(app: Desktop) {
	return (await app.superAgentRows()).map((row) => row.chatId);
}

async function waitForRow(app: Desktop, chatId: string) {
	for (let i = 0; i < 40; i++) {
		if ((await rowIds(app)).includes(chatId)) return;
		await new Promise((done) => setTimeout(done, 500));
	}
	throw new Error(
		`Row ${chatId} did not come back: ${JSON.stringify(await app.superAgentRows())}`,
	);
}

async function noProblems(app: Desktop) {
	const { toasts, pageErrors } = await app.problems();
	expect(toasts, "error toasts").toEqual([]);
	expect(pageErrors, "page errors").toEqual([]);
}

test("a person adds a Super agent with the app's own project picker, archives it and gets it back with Undo", () =>
	journey(
		context,
		"super-agent-archive-added",
		async (app) => {
			const project = await app.addProjectFromFolder();
			const done = await app.startChat("Write the release notes", {
				folder: "shop-app",
			});
			await app.waitForReply(done.chatId, "Write the release notes");
			await app.openSuperAgent(project.id);
			// The + form has no browser select: its project is a menu of the app's own.
			const scout = await app.addSuperAgent(project.id, "Scout", "research");
			expect(await rowIds(app)).toContain(scout.id);
			expect(
				await app.c.eval<boolean>(
					"!document.querySelector('.super-agent-popover select')",
					false,
				),
			).toBe(true);

			await app.archiveSuperAgent(scout.id);
			// The toast's Undo is short-lived: press it before anything else.
			await app.undoToast();
			await waitForRow(app, scout.id);
			// Archived again it stays away after a reload; the project's own one is untouched.
			await app.archiveSuperAgent(scout.id);
			await app.reload();
			expect(await rowIds(app)).not.toContain(scout.id);
			expect(await rowIds(app)).toContain(project.y2ChatId);
			await noProblems(app);
		},
		{ repos: ["shop-app"] },
	));

test("a person archives a cloud project's Super agent: its row leaves, no new one is made, and Undo brings it back", () =>
	journey(context, "super-agent-archive-primary", async (app) => {
		await app.openSidebar();
		const cloud = (await app.superAgentRows()).find(
			(row) => row.projectId && !row.projectId.startsWith("local-"),
		);
		if (!cloud?.chatId) throw new Error("The cloud project has no row");
		const projectRows = async () =>
			(await app.superAgentRows()).filter(
				(row) => row.projectId === cloud.projectId,
			);
		await app.archiveSuperAgent(cloud.chatId);
		expect(await projectRows(), "rows right after the archive").toEqual([]);
		await app.undoToast();
		await waitForRow(app, cloud.chatId);
		// Archived again: nothing waits for, or makes, a new one, even after a reload.
		await app.archiveSuperAgent(cloud.chatId);
		await app.reload();
		await new Promise((done) => setTimeout(done, 4000));
		expect(await projectRows(), "rows after a reload").toEqual([]);
		await noProblems(app);
		// The seeded project is shared with the journeys that run after this one.
		await app.unarchiveChat(cloud.chatId);
	}));
