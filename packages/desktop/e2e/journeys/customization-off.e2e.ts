import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { expect, inject, test } from "vitest";
import { journey, pairBaseProfile, REPO } from "../harness";
import { waitUntil } from "../mods";

const context = inject("e2e");

/** A style that would turn the sidebar red if anything applied it. */
const RED = "rgb(200, 0, 0)";
const STYLE = `[data-slot="sidebar"] { background: ${RED} !important; }`;
const SIDEBAR = '[data-slot="sidebar"]';

/** The customization endpoints' server function ids, from the web build the stack serves. */
function serverFnId(name: string) {
	const dir = join(REPO, "dist/server/assets");
	for (const file of readdirSync(dir)) {
		if (!file.startsWith("customizations.fn")) continue;
		const match = readFileSync(join(dir, file), "utf8").match(
			new RegExp(`id: "([0-9a-f]+)",\\s*name: "${name}"`),
		);
		if (match?.[1]) return match[1];
	}
	throw new Error(`No server function ${name} in the web build`);
}

const sessionCookie = (cookie: string) => `better-auth.session_token=${cookie}`;

/** What a customization endpoint answers this person. */
async function endpointStatus(
	name: string,
	cookie: string,
	method: "GET" | "POST",
) {
	const response = await fetch(
		`${context.origin}/_serverFn/${serverFnId(name)}`,
		{
			method,
			headers: {
				cookie: sessionCookie(cookie),
				origin: context.origin,
				"content-type": "application/json",
				"x-tsr-serverFn": "true",
			},
			// A JSON null is "no payload" to the server function handler (any other
			// body must be its serialized form), so the call reaches the handler.
			...(method === "POST" ? { body: "null" } : {}),
		},
	);
	return response.status;
}

/** The second person's id, from their session (stack.ts --second-user). */
async function secondUserId() {
	const token = decodeURIComponent(context.cookie2).split(".")[0];
	const client = new pg.Client({ connectionString: context.databaseUrl });
	await client.connect();
	try {
		const result = await client.query<{ userId: string }>(
			`select "userId" from auth_session where token=$1`,
			[token],
		);
		const id = result.rows[0]?.userId;
		if (!id) throw new Error("No session for the second person");
		return { id, client };
	} catch (error) {
		await client.end();
		throw error;
	}
}

test('with the customization flag off, the app shows and runs none of "make the app your own": no Mods, no styles, no mods service, endpoints 404', async () => {
	// The person has account styles kept from before, and this computer a cached copy:
	// nothing may apply either while the flag is off.
	const { id, client } = await secondUserId();
	try {
		await client.query(
			`insert into user_customizations(user_id,bundle,updated_at) values($1,$2::jsonb,now())
			 on conflict(user_id) do update set bundle=excluded.bundle`,
			[
				id,
				JSON.stringify({ styles: [{ path: "styles/red.css", css: STYLE }] }),
			],
		);
	} finally {
		await client.end();
	}

	// The server: the page carries neither the boot script nor the token sheet for
	// this person, while the flagged person's page carries both (the probe is right).
	const page = async (cookie: string) =>
		(
			await fetch(context.origin, {
				headers: { cookie: sessionCookie(cookie) },
			})
		).text();
	const offHtml = await page(context.cookie2);
	const onHtml = await page(context.cookie);
	expect(onHtml).toContain("__YT_USER_STYLES__");
	expect(onHtml).toMatch(/app-tokens[^"]*\.css/);
	expect(offHtml).not.toContain("__YT_USER_STYLES__");
	expect(offHtml).not.toMatch(/app-tokens[^"]*\.css/);

	// The endpoints answer 404 to this person, and work for the flagged one.
	expect(
		await endpointStatus("readMyCustomizationsFn", context.cookie2, "GET"),
	).toBe(404);
	expect(
		await endpointStatus("saveMyCustomizationsFn", context.cookie2, "POST"),
	).toBe(404);
	expect(
		await endpointStatus("readMyCustomizationsFn", context.cookie, "GET"),
	).toBe(200);

	// The desktop app, signed in as this person from its first launch.
	const profile = join(context.root, "base-profile-customization-off");
	await pairBaseProfile(context, profile, context.cookie2);
	await journey(
		{ ...context, baseProfile: profile },
		"customization-off",
		async (app) => {
			// A cached copy of the styles in this browser, then a fresh load.
			await app.c.eval(
				`localStorage.setItem("ytimesy.user-styles", ${JSON.stringify(STYLE)})`,
				false,
			);
			// The harness's reload waits for the new page: a check right after
			// `location.reload()` could pass on the old page, before it unloaded.
			await app.reload();
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.readyState === "complete" && Boolean(document.querySelector('${SIDEBAR}'))`,
						false,
					),
				"the page to load again",
				60_000,
			);
			await app.openSidebar();

			const page = await app.c.eval<{
				bootScript: boolean;
				tokenSheet: boolean;
				adopted: number;
				sidebar: string | null;
				modFrames: number;
				modsUi: number;
			}>(
				`(() => {
					const sidebar = document.querySelector('${SIDEBAR}');
					return {
						bootScript: "__YT_USER_STYLES__" in window,
						tokenSheet: Boolean(document.querySelector('link[rel="stylesheet"][href*="app-tokens"]')),
						adopted: document.adoptedStyleSheets.length,
						sidebar: sidebar ? getComputedStyle(sidebar).backgroundColor : null,
						modFrames: document.querySelectorAll('.mod-logic-frames, iframe[sandbox][srcdoc]').length,
						modsUi: document.querySelectorAll('[data-mods]').length,
					};
				})()`,
			);
			expect(page.bootScript).toBe(false);
			expect(page.tokenSheet).toBe(false);
			expect(page.adopted).toBe(0);
			expect(page.sidebar).not.toBe(RED);
			expect(page.modFrames).toBe(0);
			expect(page.modsUi).toBe(0);

			// Settings has no Mods section.
			await app.c.eval(
				`document.querySelector('[data-slot=sidebar] button.sidebar-account')?.click()`,
				false,
			);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`Boolean(document.querySelector('.settings-nav'))`,
						false,
					),
				"Settings",
			);
			const sections = await app.c.eval<string[]>(
				`[...document.querySelectorAll('.settings-nav button')].map(b => b.textContent.trim())`,
			);
			expect(sections).toContain("Account");
			expect(sections).not.toContain("Mods");
			expect(
				await app.c.eval<number>(
					`document.querySelectorAll('[data-mods]').length`,
				),
			).toBe(0);

			// The app never started its mods service: no mods folder, no saved
			// mods state (and so no watcher, plugin process or plugin tool).
			expect(existsSync(join(app.profile, "mods"))).toBe(false);
			// The probe is right: the flagged person's profile has the folder.
			expect(existsSync(join(context.baseProfile, "mods"))).toBe(true);
			expect(existsSync(join(app.profile, "mods-state.json"))).toBe(false);
			expect(existsSync(join(app.profile, "mods-off.json"))).toBe(false);
		},
	);
});
