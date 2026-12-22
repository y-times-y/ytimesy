import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");
const PICKER = `document.querySelector('[data-kind=where-it-runs] button')`;

/** What the selected thread row and the composer each say, read in one go. */
async function state(app: Desktop) {
	return app.c.eval<{
		title: string;
		badges: string[];
		provider: string | null;
		picker: string;
		toggle: boolean;
	}>(
		`(() => {
			const row = document.querySelector('li.sidebar-chat-row[data-slot=thread-row][data-selected=true]')
				?? [...document.querySelectorAll('li.sidebar-chat-row')].find(e => e.textContent.includes('New session'));
			return {
				title: row?.querySelector('[data-control=thread-title]')?.textContent ?? '',
				badges: [...(row?.querySelectorAll('[data-control=thread-badge]') ?? [])].map(e => e.dataset.meta),
				provider: row?.querySelector('[data-meta=model]')?.dataset.provider ?? null,
				picker: (${PICKER}?.textContent ?? '').trim(),
				toggle: Boolean(document.querySelector('[data-kind=chat-place] [role=radiogroup]')),
			};
		})()`,
		false,
	);
}

async function until(
	app: Desktop,
	what: string,
	ready: (now: Awaited<ReturnType<typeof state>>) => boolean,
) {
	const end = Date.now() + 15_000;
	let now = await state(app);
	while (!ready(now) && Date.now() < end) {
		await delay(200);
		now = await state(app);
	}
	expect(ready(now), `${what}: ${JSON.stringify(now)}`).toBe(true);
	return now;
}

/** The project the sidebar's "+" starts a chat in. */
async function newChatIn(app: Desktop, project: string) {
	const label = `document.querySelector('.sidebar-section-add')?.getAttribute('aria-label')`;
	const end = Date.now() + 15_000;
	while (Date.now() < end) {
		if (
			(await app.c.eval<string | null>(label, false)) ===
			`New chat in ${project}`
		)
			return;
		await delay(200);
	}
	expect(await app.c.eval(label, false)).toBe(`New chat in ${project}`);
}

async function choose(app: Desktop, place: string) {
	await app.c.eval(`${PICKER}?.click()`, false);
	await delay(400);
	await app.c.eval(
		`[...document.querySelectorAll('[role=option]')].find(e => e.textContent.includes(${JSON.stringify(place)}))?.click()`,
		false,
	);
}

test("a chat with nothing sent: its sidebar row shows the composer's place and model", () =>
	journey(
		context,
		"sidebar-row-unsent",
		async (app) => {
			await app.addProjectFromFolder();
			// The app goes to the folder's project once it is listed; leave it only after that.
			await newChatIn(app, "notes-app");
			// A chat in the cloud project, whose record exists before any message.
			await app.threadByTitle("Thread 1").then((id) => app.openThread(id));
			await app.openSidebar();
			await newChatIn(app, "ytimesy");
			await app.c.eval(
				`document.querySelector('.sidebar-section-add')?.click()`,
				false,
			);
			await until(
				app,
				"the new chat's row",
				(now) => now.title === "New session" && now.picker !== "",
			);

			await choose(app, "This computer");
			const here = await until(
				app,
				"the row after This computer",
				(now) =>
					now.picker.includes("This computer") &&
					now.badges.includes("computer"),
			);
			expect(here.badges).not.toContain("machine");
			expect(here.provider).not.toBeNull();
			expect(here.toggle, "the open-chat toggle").toBe(false);
			await app.shot("row-this-computer");
		},
		{ repos: ["notes-app"] },
	));
