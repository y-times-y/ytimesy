import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

// Several named Super agents per project (src/domain/super-agents.ts): the
// person adds one beside the project's own, names it, gives it a role,
// renames it; a project that had one keeps it as it was.

/** Waits up to 15 s for the project's Super agent row to be ready (not the pending row). */
async function readyRow(app: Desktop, projectId: string) {
	for (let i = 0; i < 30; i++) {
		const rows = await app.superAgentRows();
		if (rows.some((row) => row.projectId === projectId && !row.pending)) return;
		await new Promise((done) => setTimeout(done, 500));
	}
	throw new Error(
		`No ready Super agent row for ${projectId}: ${JSON.stringify(await app.superAgentRows())}`,
	);
}

/** No error toast and no uncaught page error during the journey. */
async function noProblems(app: Desktop) {
	const { toasts, pageErrors } = await app.problems();
	expect(toasts, "error toasts").toEqual([]);
	expect(pageErrors, "page errors").toEqual([]);
}

/** A Super agent row's title and grey line, as a person reads them. */
async function rowText(app: Desktop, chatId: string) {
	return app.c.eval<{ title: string; meta: string } | null>(
		`(() => { const r = document.querySelector('.sidebar-y2-row[data-chat-id="${chatId}"]'); return r ? { title: r.querySelector('.sidebar-chat-title')?.textContent.trim() ?? '', meta: r.querySelector('.sidebar-chat-meta')?.textContent.trim() ?? '' } : null; })()`,
		false,
	);
}

test("a person adds a second Super agent to a project, names it, gives it a role, then renames it and changes its role", () =>
	journey(
		context,
		"super-agents-add-rename",
		async (app) => {
			const project = await app.addProjectFromFolder();
			const done = await app.startChat("Write the release notes", {
				folder: "shop-app",
			});
			await app.waitForReply(done.chatId, "Write the release notes");
			await readyRow(app, project.id);
			// The project's own Super agent is open: the section's + adds to this project.
			await app.openSuperAgent(project.id);
			const scout = await app.addSuperAgent(project.id, "Scout", "research");
			expect(scout).toMatchObject({ name: "Scout", role: "research", rank: 1 });
			// Its row names it and shows its role under the name.
			expect(await rowText(app, scout.id)).toMatchObject({
				title: "Scout",
				meta: expect.stringContaining("research"),
			});
			// Both rows are the project's: its own first, then the new one.
			const rows = (await app.superAgentRows()).filter(
				(row) => row.projectId === project.id,
			);
			expect(rows.map((row) => row.chatId)).toEqual([
				project.y2ChatId,
				scout.id,
			]);

			await app.editSuperAgent("Scout", {
				name: "Finder",
				role: "release notes",
			});
			const agents = await app.superAgentsOf(project.id);
			expect(agents?.[1]).toMatchObject({
				id: scout.id,
				name: "Finder",
				role: "release notes",
			});
			expect(await rowText(app, scout.id)).toMatchObject({
				title: "Finder",
				meta: expect.stringContaining("release notes"),
			});
			// It opens as its own chat.
			await app.openSuperAgentChat(scout.id);
			// After a reload it is all still there.
			await app.reload();
			expect(await rowText(app, scout.id)).toMatchObject({ title: "Finder" });
			await noProblems(app);
		},
		{ repos: ["shop-app"] },
	));

test("a project that had one Super agent keeps it as it was: one row, the project's name, its threads' summary, nothing named", () =>
	journey(
		context,
		"super-agents-existing-unchanged",
		async (app) => {
			const project = await app.addProjectFromFolder();
			const done = await app.startChat("Write the release notes", {
				folder: "shop-app",
			});
			await app.waitForReply(done.chatId, "Write the release notes");
			await readyRow(app, project.id);
			const agents = await app.superAgentsOf(project.id);
			expect(agents).toEqual([
				{
					id: project.y2ChatId,
					projectId: project.id,
					name: null,
					role: null,
					rank: 0,
					askFirst: false,
				},
			]);
			const rows = (await app.superAgentRows()).filter(
				(row) => row.projectId === project.id,
			);
			expect(rows.map((row) => row.chatId)).toEqual([project.y2ChatId]);
			const text = await rowText(app, project.y2ChatId as string);
			expect(text?.title).toBe("shop-app");
			expect(text?.meta).not.toContain("research");
			// The cloud project the person already had: its one Super agent row too.
			const cloudRows = (await app.superAgentRows()).filter(
				(row) => row.projectId && !row.projectId.startsWith("local-"),
			);
			for (const row of cloudRows)
				expect(
					(await app.c.eval<string | null>(
						`document.querySelector('.sidebar-y2-row[data-chat-id="${row.chatId}"]')?.getAttribute('data-agent-name') ?? null`,
						false,
					)) ?? null,
				).toBeNull();
			expect(new Set(cloudRows.map((row) => row.projectId)).size).toBe(
				cloudRows.length,
			);
			await noProblems(app);
		},
		{ repos: ["shop-app"] },
	));
