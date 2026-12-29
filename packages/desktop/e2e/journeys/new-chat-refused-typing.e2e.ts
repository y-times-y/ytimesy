import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import {
	type Desktop,
	journey,
	pairBaseProfile,
	REFUSED_SEND,
} from "../harness";

const context = inject("e2e");

// Seen on Linux (second-send-typing, run 51272509946): the server call that
// makes a new chat's id failed around the first Enter. The first message came
// back into the box while the person typed the next one onto its end, then the
// page opened the project's latest chat over the box: the letters were gone,
// focus was on the page, and the next message went to that other chat.
const TEXT = "typed while it opens";
const BOX = `document.querySelector('textarea')`;
const box = (app: Desktop) =>
	app.c.eval<string>(`${BOX}?.value ?? "(no box)"`, false);
const focused = (app: Desktop) =>
	app.c.eval<boolean>(
		`Boolean(${BOX}) && document.activeElement === ${BOX}`,
		false,
	);

/**
 * Loses the page's calls that carry any of `named`: at once, or this long after
 * the next Enter. The page's own fetch, so nothing else is slowed. `refused`:
 * the server answers them with an error instead (a send whose connection only
 * dropped goes again by itself, so it never comes back to the box here).
 */
async function loseCalls(
	app: Desktop,
	named: readonly string[],
	afterEnterMs: number | null,
	refused = false,
) {
	await app.c.eval(
		`(() => {
			const real = window.fetch;
			const entered = new Promise((done) => {
				window.addEventListener("keydown", function onKey(event) {
					if (event.key !== "Enter") return;
					window.removeEventListener("keydown", onKey, true);
					done();
				}, true);
			});
			window.__lostCalls = 0;
			window.fetch = async (...args) => {
				let address = String(args[0]?.url ?? args[0]);
				try { address = decodeURIComponent(address); } catch {}
				const call = address + String(args[1]?.body ?? "");
				if (!${JSON.stringify(named)}.some((text) => call.includes(text))) return real(...args);
				const wait = ${JSON.stringify(afterEnterMs)};
				if (wait !== null) {
					await entered;
					await new Promise((done) => setTimeout(done, wait));
				}
				window.__lostCalls++;
				if (${JSON.stringify(refused)})
					return new Response(${JSON.stringify(REFUSED_SEND)}, {
						status: 429,
						headers: { "x-tss-raw": "true" },
					});
				throw new TypeError("Failed to fetch");
			};
		})()`,
		false,
	);
	return () => app.c.eval<number>("window.__lostCalls", false);
}

/** Types the next message right after the first Enter; answers what each key left. */
async function typeOn(app: Desktop, before = "") {
	const wrong: string[] = [];
	let typed = before;
	for (const letter of TEXT) {
		await app.c.send("Input.dispatchKeyEvent", {
			type: "char",
			text: letter,
			key: letter,
		});
		typed += letter;
		const value = await box(app);
		if (value !== typed || !(await focused(app)))
			wrong.push(
				`after ${JSON.stringify(typed)}: ${JSON.stringify(value)}, focus ${await focused(app)}, ${await app.path()}`,
			);
		await delay(50);
	}
	return wrong;
}

for (const { name, afterEnterMs } of [
	{ name: "before", afterEnterMs: null },
	{ name: "just after", afterEnterMs: 50 },
	{ name: "well after", afterEnterMs: 600 },
])
	test(`typing on after a new chat's first Enter loses nothing when the call for its id fails ${name} that Enter`, () =>
		journey(
			context,
			`new-chat-refused-typing-${name.replaceAll(" ", "-")}`,
			async (app) => {
				const lost = await loseCalls(app, ["avoidSessionIds"], afterEnterMs);
				const first = "Set up the linter";
				const release = app.model.hold(first);
				await app.startChatInAddedFolder(first, { raw: true });
				await app.c.send("Emulation.setCPUThrottlingRate", { rate: 4 });
				const wrong = await typeOn(app);
				await delay(2000);
				await app.c.send("Emulation.setCPUThrottlingRate", { rate: 1 });
				expect(wrong, "every letter stays, in order, focus kept").toEqual([]);
				expect(await box(app), "the box once the chat is open").toBe(TEXT);
				expect(await focused(app), "focus once the chat is open").toBe(true);
				expect(await lost(), "the call for the id was lost").toBe(1);
				release();
				const made = (await app.chats()).filter((chat) => chat.title === first);
				expect(made, "the first message is one chat").toHaveLength(1);
				const chatId = made[0]?.id as string;
				await app.waitForReply(chatId, first);
				expect(await app.path(), "the chat on screen").toContain(chatId);
				const users = (await app.history()).filter((m) => m.role === "user");
				expect(users.map((m) => m.text.trim())).toEqual([first]);
				// The letters went with the chat: a new chat's box does not show them too.
				await app.c.eval(
					`document.querySelector('.sidebar-section-add').click()`,
					false,
				);
				await delay(1000);
				expect(await box(app), "the next new chat's box").toBe("");
			},
			{ repos: ["shop-app"] },
		));

// The message then comes back to the box, before the letters typed meanwhile.
// The project's list changes next (its other chat's turn ended): that chat used
// to open over the box, and the next Enter sent the text there.
test("a new chat the server refuses keeps its box and every letter when another chat's turn ends", async () => {
	const profile = join(context.root, "profile-new-chat-refused");
	await pairBaseProfile(context, profile, context.cookie2);
	await journey(
		{ ...context, baseProfile: profile },
		"new-chat-refused-kept",
		async (app) => {
			const other = "Write the release notes";
			const finish = app.model.hold(other);
			const { chatId } = await app.startChatInAddedFolder(other, {
				source: "claude-code",
			});
			const first = "Set up the linter";
			// The call for the id and every send after it, refused.
			await loseCalls(app, ["avoidSessionIds", first, TEXT], 50, true);
			await app.startChatInAddedFolder(first, {
				source: "claude-code",
				raw: true,
			});
			await app.c.send("Emulation.setCPUThrottlingRate", { rate: 4 });
			for (const letter of TEXT) {
				await app.c.send("Input.dispatchKeyEvent", {
					type: "char",
					text: letter,
					key: letter,
				});
				await delay(50);
			}
			await delay(2000);
			await app.c.send("Emulation.setCPUThrottlingRate", { rate: 1 });
			const held = await box(app);
			expect(held.startsWith(first), `the message is back: ${held}`).toBe(true);
			expect(
				held.slice(first.length).replaceAll("\n", ""),
				"every letter, in order, after it",
			).toBe(TEXT);
			// The other chat's turn ends; the next Enter, refused too, reads the list.
			finish();
			await app.waitForState(chatId, "idle");
			await delay(1000);
			for (const type of ["rawKeyDown", "keyUp"])
				await app.c.send("Input.dispatchKeyEvent", {
					type,
					key: "Enter",
					code: "Enter",
					windowsVirtualKeyCode: 13,
				});
			await delay(5000);
			expect(await app.path(), "the new chat stays on screen").toBe("/");
			expect(await box(app), "the text in the box").toBe(held);
			expect(await focused(app), "focus").toBe(true);
		},
		{
			repos: ["notes-app"],
			claudeCode: true,
			env: () => ({ YTIMESY_LOCAL_ONLY: "nobody" }),
			expectedToasts: [/./],
		},
	);
}, 150_000);
