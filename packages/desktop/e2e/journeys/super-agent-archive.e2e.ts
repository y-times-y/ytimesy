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

/** Settings > Archived > Restore, on the one Super agent archived there. */
async function restoreFromSettings(app: Desktop) {
	const until = async (what: string, expression: string) => {
		for (let i = 0; i < 40; i++) {
			if (await app.c.eval<boolean>(`Boolean(${expression})`, false)) return;
			await new Promise((done) => setTimeout(done, 250));
		}
		throw new Error(`Settings: no ${what}`);
	};
	const nav = "document.querySelector('.settings-nav')";
	await app.openSidebar();
	await app.c.eval(
		"document.querySelector('[data-slot=sidebar] button.sidebar-account')?.click()",
		false,
	);
	await until("sections", nav);
	const archived = `[...document.querySelectorAll('.settings-nav button')].find((b) => b.textContent.trim() === 'Archived')`;
	await app.c.eval(`(${archived})?.click()`, false);
	const restore = `[...document.querySelectorAll('.settings-row')].find((r) => r.textContent.includes('Super agent · This computer'))?.querySelector('button')`;
	await until("archived Super agent", restore);
	await app.c.eval(`(${restore}).click()`, false);
	await until("restored row gone", `!(${restore})`);
	await app.c.eval(
		"document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))",
		false,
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

test("a person archives a computer project's own Super agent: its row leaves, nothing makes or wakes one, and Undo or Settings brings it back", () =>
	journey(
		context,
		"super-agent-archive-first-local",
		async (app) => {
			const project = await app.addProjectFromFolder();
			const first = project.y2ChatId ?? "";
			await app.openSuperAgent(project.id);
			expect(await app.path(), "the Super agent's own chat").toContain(first);
			// It never ran: no model is chosen in it yet.
			await app.pickModel(0, "anthropic");
			await app.send("Hello there");
			await app.waitForReply(first, "Hello there");
			await app.archiveSuperAgent(first);
			await app.undoToast();
			await waitForRow(app, first);

			await app.archiveSuperAgent(first);
			await app.reload();
			await new Promise((done) => setTimeout(done, 3000));
			const rows = async () =>
				(await app.superAgentRows()).filter(
					(row) => row.projectId === project.id,
				);
			expect(await rows(), "rows after a reload").toEqual([]);
			// A thread of the project runs as before, and wakes nobody.
			const text = "Write the release notes";
			const thread = await app.startChat(text, { folder: "shop-app" });
			await app.waitForReply(thread.chatId, text);
			await new Promise((done) => setTimeout(done, 4000));
			expect(
				app.model.requests.filter((request) =>
					request.lastUser.includes("Something changed in this project"),
				),
				"wakes while archived",
			).toEqual([]);
			expect(await rows(), "rows after a thread ran").toEqual([]);

			// Later, without the toast: Settings > Archived.
			await restoreFromSettings(app);
			await waitForRow(app, first);
			await app.openSuperAgent(project.id);
			const history = await app.history();
			expect(
				history.some((message) => message.text.includes("Hello there")),
				"its chat was kept",
			).toBe(true);
			await noProblems(app);
		},
		{ repos: ["shop-app"] },
	));
