import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { waitUntil } from "../mods";

const context = inject("e2e");

// 2026-12-31: Grok was gone from "This computer" and the model list did not
// say why: xAI had ended a sign-in nobody used for weeks. The list now says so
// and signs in, and the app renews the sign-in every few days by itself.

const PICKER = `document.querySelector('#session-harness-select')`;
const GROK = `document.querySelector('[data-local-source="x-ai"]')`;
const DAYS = "grok-days";

/** The model list on Grok, as a person opens it. */
async function openGrok(app: Desktop) {
	await waitUntil(
		() =>
			app.c.eval<boolean>(
				`(() => { if (${GROK}) return true; const tab = document.querySelector('[data-provider-section="x-ai"]'); if (tab) tab.click(); else ${PICKER}?.click(); return false; })()`,
				false,
			),
		"Grok in the model list",
		20_000,
	);
}
const grokText = (app: Desktop) =>
	app.c.eval<string>(`${GROK}?.innerText ?? ''`, false);
const says = (app: Desktop, words: string, timeoutMs = 20_000) =>
	waitUntil(
		async () => (await grokText(app)).includes(words),
		`"${words}" over the Grok models`,
		timeoutMs,
	);
/** Clicks the button over the Grok models that has these words. */
async function press(app: Desktop, label: string) {
	const buttons = await app.c.eval<string[]>(
		`[...${GROK}.querySelectorAll('button')].map((b) => b.textContent)`,
		false,
	);
	const at = buttons.findIndex((text) => text.includes(label));
	expect(at, `"${label}" over the Grok models`).toBeGreaterThanOrEqual(0);
	await app.c.eval(`${GROK}.querySelectorAll('button')[${at}].click()`, false);
}

test("Grok signs in from the model list, stays signed in for weeks, and says so when xAI ends it", () =>
	journey(
		context,
		"grok-sign-in",
		async (app) => {
			// xAI, as its sign-in works: each refresh token is good once.
			let approved = false;
			let ended = false;
			let count = 0;
			const renewals: string[] = [];
			const refused: string[] = [];
			const next = () => {
				count++;
				return { accessToken: `access-${count}`, refreshToken: `r-${count}` };
			};
			app.model.grokToken = (asked) => {
				if ("deviceCode" in asked) return approved ? next() : "pending";
				if (ended || asked.refreshToken !== `r-${count}`) {
					refused.push(asked.refreshToken);
					return "refused";
				}
				renewals.push(asked.refreshToken);
				return next();
			};

			await app.addProjectFromFolder();
			await app.startChat("Say hello");
			await openGrok(app);
			await says(app, "Not signed in on this computer");
			expect(await grokText(app)).toContain("Sign in with Grok");
			await app.shot("grok-sign-in-1-not-signed-in");

			await press(app, "Sign in with Grok");
			await says(app, "GROK-2468");
			await app.shot("grok-sign-in-2-code");
			await app.c.eval(`${GROK}.querySelector('a').click()`, false);
			await waitUntil(
				async () =>
					existsSync(app.openedLinksFile) &&
					readFileSync(app.openedLinksFile, "utf8")
						.split("\n")
						.some(
							(link) => link.trim() === "https://accounts.x.ai/oauth2/device",
						),
				"xAI's page opened in the browser",
				10_000,
			);

			// Approved there: the models appear in the list that is open.
			approved = true;
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`Boolean(${GROK}?.querySelector('[data-model-option]'))`,
						false,
					),
				"the Grok models to pick",
				30_000,
			);
			const signedIn = await grokText(app);
			expect(signedIn).not.toContain("Sign in with Grok");
			expect(signedIn).toContain("Using your Grok plan");
			expect(signedIn).toContain("In plan");
			await app.shot("grok-sign-in-3-signed-in");
			await app.c.eval(
				`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
				false,
			);
			const chat = await app.startChat("Tidy the parser", {
				source: "x-ai",
				model: 0,
			});
			await app.waitForReply(chat.chatId, "Tidy the parser");
			expect(app.model.requestsFor("Tidy the parser")[0]?.model).toMatch(
				/^grok/,
			);

			// Two days on nothing is asked; after four it is renewed, once.
			const days = (count: number) =>
				writeFileSync(join(app.dir, DAYS), String(count));
			days(2);
			await new Promise((resolve) => setTimeout(resolve, 2_000));
			expect(renewals).toEqual([]);
			days(4.5);
			await waitUntil(
				async () => renewals.length > 0,
				"the sign-in renewed in the background",
				10_000,
			);
			await new Promise((resolve) => setTimeout(resolve, 2_000));
			expect(renewals).toEqual(["r-1"]);
			// The chat goes on with the renewed one.
			await app.send("Tidy it again");
			await app.waitForReply(chat.chatId, "Tidy it again");
			expect(refused).toEqual([]);

			// xAI ends it: the list says so, and one press signs in again.
			approved = false;
			ended = true;
			days(9.5);
			await waitUntil(
				async () => refused.length > 0,
				"xAI to refuse the sign-in",
				10_000,
			);
			await openGrok(app);
			await says(app, "Signed out on this computer");
			await app.shot("grok-sign-in-4-signed-out");
			// The same button is in Settings, where "Add a key" leads.
			await press(app, "Add a key");
			const row = `[...document.querySelectorAll('.settings-row')].find((r) => r.textContent.includes('Signed out on this computer'))`;
			const inSettings = `[...(${row}?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Sign in with Grok')`;
			await waitUntil(
				() => app.c.eval<boolean>(`Boolean(${inSettings})`, false),
				"the sign-in in Settings",
				20_000,
			);
			await app.c.eval(`${row}.scrollIntoView({ block: 'center' })`, false);
			await app.shot("grok-sign-in-5-settings");
			await app.c.eval(`${inSettings}.click()`, false);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.querySelector('.settings-row [data-kind="grok-code"]')?.textContent.includes('GROK-2468') ?? false`,
						false,
					),
				"the code in Settings",
				20_000,
			);
			await app.shot("grok-sign-in-6-settings-code");
			approved = true;
			ended = false;
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`window.ytimesyDesktop.local.status().then((s) => s.providers.includes('xai') && s.grokSignIn.status === 'ready')`,
					),
				"Grok signed in again",
				30_000,
			);
			expect(refused).toEqual(["r-2"]);
			const { toasts, pageErrors } = await app.problems();
			expect(toasts).toEqual([]);
			expect(pageErrors).toEqual([]);
		},
		{
			repos: ["parser-app"],
			grok: "key",
			env: (dir) => ({ YTIMESY_DEV_GROK_DAYS_FILE: join(dir, DAYS) }),
		},
	));
