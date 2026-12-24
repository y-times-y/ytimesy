import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey, pairBaseProfile } from "../harness";
import { addExample, closeSettings, waitUntil } from "../mods";

const context = inject("e2e");

// Before a release, on a Mac (docs/desktop-update-rehearsal.md): the released
// app and the one about to be, on one profile of their own. What a person has
// in the old one is there in the new one, and still there after going back.
//   E2E_UPDATE_FROM, E2E_UPDATE_TO: the two ytimesy.app folders, signed and unpacked.
const FROM = process.env.E2E_UPDATE_FROM;
const TO = process.env.E2E_UPDATE_TO;
const binary = (app: string) => join(app, "Contents/MacOS/ytimesy");
const versionOf = (app: string) =>
	execFileSync(
		"/usr/libexec/PlistBuddy",
		[
			"-c",
			"Print CFBundleShortVersionString",
			join(app, "Contents/Info.plist"),
		],
		{ encoding: "utf8" },
	).trim();

const PLAIN = "Plain chat, first message";
const PLAIN_TWO = "Plain chat, second message";
const MODDED = "Chat with a mod on";
const LONG = "A long turn that is cut off";
const QUEUED = "The message that waits";
const PRIVACY = `document.querySelector('[data-replay-choice] [role=switch]')`;

/** The colour the mod's theme sets. */
const LOOK = `getComputedStyle(document.documentElement).getPropertyValue('--app-canvas').trim()`;

const page = <T>(app: Desktop, code: string) => app.c.eval<T>(code, false);
/** The person's messages in the open chat, each with how often it shows. */
async function counts(app: Desktop, texts: readonly string[]) {
	const shown = (await app.history()).filter(({ role }) => role === "user");
	return Object.fromEntries(
		texts.map((text) => [
			text,
			shown.filter((message) => message.text.includes(text)).length,
		]),
	);
}
const replies = async (app: Desktop, text: string) =>
	(await app.history()).filter(
		({ role, text: said }) =>
			role === "assistant" && said.includes(`Echo: ${text}`),
	).length;
/**
 * What was said after the message that waited. Its request also carries the
 * cut-off message nobody answered, which the scripted model echoes first.
 */
const afterQueued = async (app: Desktop) => {
	const all = await app.history();
	return all
		.slice(all.findIndex(({ text }) => text.includes(QUEUED)) + 1)
		.map(({ role }) => role);
};
const waiting = (app: Desktop) =>
	page<number>(
		app,
		`document.querySelectorAll('button[aria-label="Send queued message"]').length`,
	);

async function openPrivacy(app: Desktop) {
	await app.openSidebar();
	await page(
		app,
		`document.querySelector('[data-slot=sidebar] button.sidebar-account')?.click()`,
	);
	await waitUntil(
		() =>
			page<boolean>(app, `Boolean(document.querySelector('.settings-nav'))`),
		"Settings",
	);
	await page(
		app,
		`[...document.querySelectorAll('.settings-nav button')].find((e) => e.textContent.trim() === 'Privacy')?.click()`,
	);
	await waitUntil(
		() =>
			page<boolean>(
				app,
				`['true','false'].includes(${PRIVACY}?.getAttribute('aria-checked'))`,
			),
		"the switch for usage and crash reports",
	);
}
const privacy = (app: Desktop) =>
	page<string>(app, `${PRIVACY}.getAttribute('aria-checked')`);

/** What the app shows of the person, the settings and the look. */
async function state(app: Desktop) {
	await openPrivacy(app);
	const shares = await privacy(app);
	await closeSettings(app);
	const status = await app.c.eval<{ paired: boolean }>(
		"window.ytimesyDesktop.local.status()",
	);
	const consent = join(app.profile, "diagnostics-consent.json");
	const saved = () =>
		existsSync(consent)
			? JSON.parse(readFileSync(consent, "utf8")).allowed
			: null;
	// The app reads the page's choice every 30 s, and follows it.
	await waitUntil(
		async () => String(saved()) === shares,
		"the app's own file to agree with the switch",
		45_000,
	);
	return {
		account: await page<string>(
			app,
			`document.querySelector('[data-slot=sidebar] button.sidebar-account')?.innerText.trim() ?? ''`,
		),
		paired: status.paired,
		shares,
		savedChoice: saved(),
		canvas: await page<string>(app, LOOK),
	};
}
const running = (app: Desktop) =>
	page<string>(app, "navigator.userAgent").then(
		(agent) => agent.match(/ytimesy[^ /]*\/(\S+)/i)?.[1] ?? agent,
	);

test.skipIf(!FROM || !TO)(
	"an update keeps the sign-in, every chat and message, the queue, a mod and a setting, and so does going back",
	async () => {
		const from = FROM as string;
		const to = TO as string;
		const profile = join(context.root, "profile-update-keeps");
		await pairBaseProfile(context, profile, context.cookie, binary(from));
		await journey(
			{ ...context, baseProfile: profile },
			"update-keeps-profile",
			async (app) => {
				const note = (line: string) => console.info(`KEEPS ${line}`);
				const clean = async (where: string) => {
					const { toasts, pageErrors } = await app.problems();
					expect({ where, toasts, pageErrors }).toEqual({
						where,
						toasts: [],
						pageErrors: [],
					});
				};
				note(`${versionOf(from)} | the app says ${await running(app)}`);
				const plainLook = await page<string>(app, LOOK);

				// The old version: two chats, a mod, a setting.
				const plain = (await app.startChat(PLAIN)).chatId;
				await app.waitForReply(plain, PLAIN);
				await app.send(PLAIN_TWO);
				await app.waitForReply(plain, PLAIN_TWO);
				await addExample(app, "calm-light");
				await waitUntil(
					async () => (await page<string>(app, LOOK)) !== plainLook,
					"the mod's colours",
				);
				const modded = (await app.startChat(MODDED)).chatId;
				await app.waitForReply(modded, MODDED);
				await openPrivacy(app);
				const shared = await privacy(app);
				await page(app, `${PRIVACY}.click()`);
				await waitUntil(
					async () => (await privacy(app)) !== shared,
					"the setting changed",
				);
				await closeSettings(app);
				// Quit as a person does: Chromium writes the page's storage a while
				// after a change, so a kill seconds later loses it in any version.
				await app.restart();
				const before = await state(app);
				expect(before.shares).not.toBe(shared);
				expect(before.paired).toBe(true);
				note(`before: ${JSON.stringify(before)}`);

				// A message waits behind a running turn when the old version ends.
				await app.openThread(plain);
				const releaseLong = app.model.hold(LONG);
				const releaseQueued = app.model.hold(QUEUED);
				await app.send(LONG);
				await app.waitForState(plain, "running", 30_000);
				await app.send(QUEUED);
				await waitUntil(async () => (await waiting(app)) === 1, "one waiting");
				await clean("the old version");
				await app.shot("keeps-1-old");
				await delay(3000);

				app.useApp(binary(to));
				await app.restartAfterKill();
				note(`${versionOf(to)} | the app says ${await running(app)}`);
				const after = await state(app);
				note(`after:  ${JSON.stringify(after)}`);
				expect(after).toEqual(before);
				const listed = (await app.chats()).map((chat) => chat.id);
				expect(listed).toEqual(expect.arrayContaining([plain, modded]));

				await app.openThread(plain);
				const all = [PLAIN, PLAIN_TWO, LONG, QUEUED];
				await delay(3000);
				note(
					`the queue after the update: ${await waiting(app)} waiting, state ${(await app.chats()).find((chat) => chat.id === plain)?.state}, asked ${app.model.requestsFor(QUEUED).length}`,
				);
				await app.shot("keeps-2-new");
				releaseLong();
				releaseQueued();
				await waitUntil(
					async () => (await afterQueued(app)).length > 0,
					"the reply to the message that waited",
					60_000,
				);
				await app.waitForState(plain, "idle", 30_000);
				expect(await afterQueued(app)).toEqual(["assistant"]);
				expect(app.model.requestsFor(QUEUED), "asked once").toHaveLength(1);
				const once = Object.fromEntries(all.map((text) => [text, 1]));
				expect(await counts(app, all)).toEqual(once);
				expect(await waiting(app), "nothing left waiting").toBe(0);
				for (const text of [PLAIN, PLAIN_TWO])
					expect(await replies(app, text), `replies to ${text}`).toBe(1);

				await app.openThread(modded);
				expect(await counts(app, [MODDED])).toEqual({ [MODDED]: 1 });
				expect(await replies(app, MODDED)).toBe(1);
				const sentNew = "Sent in the new version";
				await app.send(sentNew);
				await app.waitForReply(modded, sentNew);
				await clean("the new version");
				await app.shot("keeps-3-new-sent");
				note("the new version kept everything and answers in the old chat");

				// And back, as a rolled-back channel does.
				app.useApp(binary(from));
				await app.restart();
				note(`${versionOf(from)} | the app says ${await running(app)}`);
				expect(await state(app)).toEqual(before);
				await app.openThread(plain);
				await waitUntil(
					async () => (await afterQueued(app)).join() === "assistant",
					"the old chat's last reply",
				);
				expect(await counts(app, all)).toEqual(once);
				await app.openThread(modded);
				await waitUntil(
					async () => (await replies(app, sentNew)) === 1,
					"what the new version wrote",
				);
				expect(await counts(app, [MODDED, sentNew])).toEqual({
					[MODDED]: 1,
					[sentNew]: 1,
				});
				const sentBack = "Sent after going back";
				await app.send(sentBack);
				await app.waitForReply(modded, sentBack);
				await clean("back on the old version");
				await app.shot("keeps-4-back");
				note("going back kept everything too");
			},
			{ repos: ["shop-app"], app: binary(from) },
		);
	},
	600_000,
);
