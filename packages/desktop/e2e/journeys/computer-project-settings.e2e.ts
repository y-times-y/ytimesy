import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import {
	type AnyPage,
	askServerFn,
	closeSettings,
	inApp,
	inBrowser,
	openSettings,
	openSettingsSection,
	RAW_ERROR,
	settingsSections,
	settingsText,
	until,
	watchLocalIdsInApp,
	watchLocalIdsInBrowser,
} from "../computer-project";
import { type Desktop, journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// The owner's report of 2026-12-23: Settings > Project of a project that is
// only a folder on this computer printed the server's validation errors
// ("Invalid UUID") under Environment, Machine size and Internet access, and a
// database error under Secrets. The server knows no such project (its id is
// the app's, `local-…`), so no page asks it about one.

const headings = (page: AnyPage) =>
	page.eval<string[]>(
		"[...document.querySelectorAll('.settings-body h3')].map((h) => h.textContent.trim())",
	);

/** A folder project with one finished chat, open in the app. */
async function folderProject(app: Desktop) {
	const project = await app.addProjectFromFolder();
	const text = "Write the release notes";
	const { chatId } = await app.startChat(text, { folder: "shop-app" });
	await app.waitForReply(chatId, text);
	return { project, chatId, text };
}

/** The Project page: only what holds for a folder of this computer, and no raw error. */
async function projectPageIsClean(page: AnyPage) {
	await openSettings(page);
	await openSettingsSection(page, "Project");
	// Every section has had the time to read (or fail to).
	await delay(4000);
	const text = await settingsText(page);
	expect(text, "the Project page").not.toMatch(RAW_ERROR);
	expect(text, "the project shown").toContain("shop-app");
	expect(text).toContain("This project is only on your computer");
	const shown = await headings(page);
	for (const cloudOnly of [
		"Environment",
		"Machine size",
		"Internet access",
		"Secrets",
		"Training",
		"Super agent",
		"Y²",
	])
		expect(shown, `${page.name}: ${cloudOnly}`).not.toContain(cloudOnly);
	return shown;
}

test("Settings > Project of a folder on this computer shows no server error, asks the server nothing, and its push switch is that folder's own", () =>
	journey(
		context,
		"computer-project-settings",
		async (app) => {
			const asked = await watchLocalIdsInApp(app);
			await folderProject(app);
			const page = inApp(app);
			await openSettings(page);
			await openSettingsSection(page, "Project");
			await delay(4000);
			await app.shot("project-settings-app");
			const shown = await projectPageIsClean(page);
			expect(asked(), "requests naming the computer's project").toEqual([]);

			// What works for a folder here stays: how agents push from it.
			expect(shown).toContain("Git");
			const switches = `[...document.querySelectorAll('.settings-body [role=switch]')]`;
			expect(
				await page.eval<string[]>(
					`[...document.querySelectorAll('.settings-body .settings-row-title')].map((e) => e.textContent.trim()).filter((t) => t.startsWith('Allow pushes'))`,
				),
				"one switch, for this folder",
			).toEqual(["Allow pushes to the default branch without asking"]);
			const guardOff = () =>
				app.c.eval<string[]>(
					"window.ytimesyDesktop.local.status().then((s) => s.defaultPushGuardOff ?? [])",
				);
			await page.eval(`${switches}[0].click()`);
			const off = await until("the folder's own choice", async () => {
				const folders = await guardOff();
				return folders.length ? folders : null;
			});
			expect(off).toHaveLength(1);
			expect(off?.[0]).toMatch(/shop-app$/);
			await page.eval(`${switches}[0].click()`);
			await until(
				"the choice taken back",
				async () => (await guardOff()).length === 0,
			);
			expect(asked()).toEqual([]);
		},
		{ repos: ["shop-app", "other-app"] },
	));

test("in a browser too, Settings > Project of a computer's folder shows no server error and asks the server nothing", () =>
	journey(
		context,
		"computer-project-settings-web",
		async (app) => {
			const { project, chatId, text } = await folderProject(app);
			const web = await WebPage.open(context);
			try {
				const asked = watchLocalIdsInBrowser(web);
				await web.openComputerChat(chatId, text);
				const page = inBrowser(web);
				await openSettings(page);
				await openSettingsSection(page, "Project");
				await delay(4000);
				await web.shot("project-settings-browser", process.env.E2E_SHOTS);
				await projectPageIsClean(page);
				expect(asked(), "requests naming the computer's project").toEqual([]);
				// An older page still asks: the server refuses in plain words.
				for (const fn of [
					{
						file: "src/features/workspace/machine-size.fn.ts",
						name: "readMachineSizeFn",
					},
					{
						file: "src/features/workspace/project-secrets.fn.ts",
						name: "listProjectSecretsFn",
					},
				])
					expect(await askServerFn(page, fn, project.id), fn.name).toEqual({
						status: 404,
						text: "Project is not available.",
					});
			} finally {
				await web.close();
			}
		},
		{ repos: ["shop-app"] },
	));

// The same class of error on every other page a person opens with such a
// project selected: each page is opened, and each request that named the
// project is listed with the server's answer.
async function sweep(page: AnyPage, asked: () => readonly { url: string }[]) {
	const wrong: string[] = [];
	const look = async (where: string) => {
		await delay(1800);
		const text = await page.eval<string>("document.body.innerText");
		const raw = RAW_ERROR.exec(text);
		if (raw) wrong.push(`${where}: shows ${raw[0]}`);
		if (text.includes("Something went wrong"))
			wrong.push(`${where}: Something went wrong`);
		for (const request of asked().slice(told))
			wrong.push(`${where}: asked ${decodeURIComponent(request.url)}`);
		told = asked().length;
		looked.push(where);
	};
	let told = 0;
	const looked: string[] = [];
	const click = (code: string) => page.eval(`(${code})?.click()`);
	await look("the chat");
	await click(
		`document.querySelector('button[aria-label="Open right sidebar"]')`,
	);
	await look("the right panel");
	const cards = `[...document.querySelectorAll('.overview-card')].filter((e) => e.getClientRects().length)`;
	const count = await page.eval<number>(`${cards}.length`);
	for (let index = 0; index < count; index++) {
		const name = await page.eval<string>(
			`${cards}[${index}]?.querySelector('strong')?.textContent ?? ''`,
		);
		await click(`${cards}[${index}]`);
		await look(`the right panel's ${name}`);
		await click("document.querySelector('.inspector-tabs > button')");
		await delay(400);
	}
	await openSettings(page);
	for (const section of await settingsSections(page)) {
		await openSettingsSection(page, section);
		await look(`Settings > ${section}`);
	}
	await closeSettings(page);
	for (const label of ["Issues", "Pull requests", "Memory"]) {
		await click(
			`[...document.querySelectorAll('nav.sidebar-nav .sidebar-nav-item')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(label)}))`,
		);
		await look(label);
	}
	await click("document.querySelector('.sidebar-new-project')");
	await look("New project");
	await page.eval(
		"document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))",
	);
	console.log(`[sweep] ${page.name}: ${looked.join(", ")}`);
	return wrong;
}

test(
	"with a folder of this computer selected, no page shows a raw error or asks the server about it",
	() =>
		journey(
			context,
			"computer-project-sweep",
			async (app) => {
				const asked = await watchLocalIdsInApp(app);
				const { project, chatId, text } = await folderProject(app);
				const page = inApp(app);
				expect.soft(await sweep(page, asked), "in the app").toEqual([]);

				// Its Super agent, a slash command and a new chat of it.
				await app.openSuperAgent(project.id);
				await delay(1500);
				await app.openThread(chatId);
				await app.typeInComposer("/");
				await delay(2000);
				await app.clearComposer();
				await app.reload();
				await delay(6000);
				expect
					.soft(
						asked().map((request) => decodeURIComponent(request.url)),
						"every request of the app that named the project",
					)
					.toEqual([]);

				const web = await WebPage.open(context);
				try {
					const askedThere = watchLocalIdsInBrowser(web);
					await web.openComputerChat(chatId, text);
					expect
						.soft(await sweep(inBrowser(web), askedThere), "in a browser")
						.toEqual([]);
				} finally {
					await web.close();
				}
			},
			{ repos: ["shop-app"] },
		),
	300_000,
);
