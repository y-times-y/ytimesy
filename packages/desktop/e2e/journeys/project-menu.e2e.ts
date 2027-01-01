import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { waitUntil } from "../mods";

const context = inject("e2e");

/** The open project menu: what it offers, and whether New project is in view. */
const MENU = `(() => {
	const menu = document.querySelector('.project-picker');
	if (!menu) return null;
	const add = [...menu.querySelectorAll('.project-picker-new')].find((e) => e.textContent.includes('New project'));
	const inView = (e) => {
		const box = e.getBoundingClientRect(), edge = menu.getBoundingClientRect();
		return box.height > 0 && box.top >= edge.top && box.bottom <= edge.bottom;
	};
	return {
		search: Boolean(menu.querySelector('[aria-label="Search projects"]')),
		newProject: Boolean(add) && inView(add),
		adding: Boolean(menu.querySelector('.open-folder')),
		folders: [...menu.querySelectorAll('[role=option]')].map((e) => e.textContent.trim()),
	};
})()`;
type Menu = {
	readonly search: boolean;
	readonly newProject: boolean;
	readonly adding: boolean;
	readonly folders: readonly string[];
} | null;

// 2027-01-01: on a Mac the project's name in the headline opened a plain list
// of folders, and the sidebar's New project opened another menu over it, whose
// Back led to a third list.
test("the project's name and New project open one menu", () =>
	journey(
		context,
		"project-menu",
		async (app) => {
			const menu = () => app.c.eval<Menu>(MENU, false);
			const click = (selector: string) =>
				app.c.eval(`document.querySelector('${selector}').click()`, false);
			await app.addProjectFromFolder();
			const name = '[data-kind=local-folder] [aria-label="Project folder"]';
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`Boolean(document.querySelector('${name}')?.textContent.includes('shop-app')) && !document.querySelector('.project-picker')`,
						false,
					),
				"the folder's name in the headline, and the menu closed",
			);
			await click(name);
			await waitUntil(async () => (await menu()) !== null, "the menu");
			const byName = await menu();
			expect(byName).toMatchObject({
				search: true,
				newProject: true,
				adding: false,
			});
			expect(byName?.folders).toContain("shop-app");
			await app.shot("project-menu-list");

			await app.c.eval(
				`[...document.querySelectorAll('.project-picker-new')].find((e) => e.textContent.includes('New project')).click()`,
				false,
			);
			await waitUntil(
				async () => (await menu())?.adding === true,
				"the ways to add a project",
			);
			await app.shot("project-menu-adding");
			await click(".add-project-panel-back");
			await waitUntil(
				async () => (await menu())?.adding === false,
				"the list again",
			);
			expect(await menu()).toEqual(byName);
		},
		{ repos: ["shop-app"] },
	));
