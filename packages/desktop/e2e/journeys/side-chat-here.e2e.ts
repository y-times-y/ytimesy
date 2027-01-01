import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { waitUntil } from "../mods";

const context = inject("e2e");

const side = (app: Desktop) =>
	app.c.eval<string>(
		`document.querySelector('.side-chat')?.innerText ?? ''`,
		false,
	);

/** Types in the side chat's own box and sends. */
async function ask(app: Desktop, text: string) {
	// The test model answers to the longest message it knows, and Main's are in the note.
	app.model.sent.add(text);
	await app.c.eval(`document.querySelector('#side-chat-draft').focus()`, false);
	await app.c.send("Input.insertText", { text });
	await waitUntil(
		async () =>
			(await app.c.eval<string>(
				`(() => { const box = document.querySelector('#side-chat-draft'); return box.value ?? box.innerText; })()`,
				false,
			)) === text,
		"the side chat's box holds the message",
	);
	await app.typeEnter();
}

/**
 * A side chat beside a chat this computer alone holds: it was sent to the
 * server, which has no such chat or project ("Project is not available.").
 */
test.each([
	["Claude Code", true],
	["our own agent", false],
])(
	"a side chat beside a chat on this computer answers, and is no thread (%s)",
	(_name, claudeCode) =>
		journey(
			context,
			`side-chat-here-${claudeCode ? "claude" : "own"}`,
			async (app) => {
				await app.addProjectFromFolder();
				const { chatId } = await app.startChat(
					"What is in this folder?",
					claudeCode ? { source: "claude-code" } : undefined,
				);
				await app.waitForReply(chatId, "What is in this folder?");
				await app.typeInComposer("/side");
				await app.typeEnter();
				await waitUntil(
					() =>
						app.c.eval<boolean>(
							`Boolean(document.querySelector('#side-chat-draft'))`,
							false,
						),
					"the side chat opens",
				);
				await ask(app, "What is Main working on in this folder?");
				await waitUntil(
					async () =>
						/Echo: [\s\S]*What is Main working on in this folder\?/.test(
							await side(app),
						),
					"the side chat answers",
				);
				await app.shot("side-chat-answered");
				await ask(app, "And is there anything left to do in this folder?");
				await waitUntil(
					async () =>
						/Echo: [\s\S]*And is there anything left to do in this folder\?/.test(
							await side(app),
						),
					"the side chat answers again",
				);
				// The person's own words are shown, never the note its model reads.
				expect(await side(app)).not.toContain("Main chat right now");
				// On Main's own model and plan: it went to a paid key of this Mac instead.
				if (claudeCode)
					expect(
						app.model.requests
							.filter((request) =>
								request.lastUser.includes("What is Main working on"),
							)
							.map((request) => request.tools),
						"the side chat ran in Claude Code, which the stand-in sends without our tools",
					).toEqual([[]]);
				// It is drawn as the chat it is.
				const colours = await app.c.eval<string[]>(
					`['.side-chat', '.welcome-panel'].map((name) => getComputedStyle(document.querySelector(name)).backgroundColor)`,
					false,
				);
				expect(colours[0]).toBe(colours[1]);
				// Main holds only its own conversation and the side chat is no thread.
				const listed = await app.c.eval<{ id: string }[]>(
					"window.ytimesyDesktop.chats.list().then((list) => list.chats)",
				);
				expect(listed.filter((chat) => chat.id === chatId)).toHaveLength(1);
				expect(JSON.stringify(listed)).not.toContain(
					"What is Main working on in this folder?",
				);
				await app.shot("side-chat-second");
			},
			{ repos: ["shop-app"], ...(claudeCode ? { claudeCode: true } : {}) },
		),
);

// 2026-12-31, the full Mac run of 0.2.0: a message sent the moment the side chat
// opened was refused, "This project is a folder on this computer. Choose this
// computer to chat.", because its new message box had not heard from the app yet
// which computer this is. The refusal then stayed.
test("a side chat answers a message sent the moment it opens", () =>
	journey(
		context,
		"side-chat-early-send",
		async (app) => {
			await app.addProjectFromFolder();
			const first = "What is in this folder?";
			const { chatId } = await app.startChat(first, { source: "claude-code" });
			await app.waitForReply(chatId, first);
			const early = "Anything I should know about this folder right now?";
			app.model.sent.add(early);
			// In the page: typed and sent in the same moment the box is drawn, before
			// any answer of the app can arrive.
			await app.c.eval(
				`(() => {
					window.__sideSent = null;
					const seen = new MutationObserver(() => {
						const box = document.querySelector('#side-chat-draft');
						if (!box) return;
						seen.disconnect();
						box.focus();
						document.execCommand('insertText', false, ${JSON.stringify(early)});
						window.__sideSent = box.value ?? box.innerText;
						box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
					});
					seen.observe(document.body, { childList: true, subtree: true });
				})()`,
				false,
			);
			await app.typeInComposer("/side");
			await app.typeEnter();
			await waitUntil(
				async () =>
					(await app.c.eval<string | null>("window.__sideSent", false)) ===
					early,
				"the message is typed as the box appears",
			);
			await waitUntil(
				async () =>
					/Echo: [\s\S]*Anything I should know about this folder right now\?/.test(
						await side(app),
					),
				"the side chat answers",
			);
			expect(await side(app)).not.toMatch(
				/Choose this computer|not paired with your account/,
			);
		},
		{ repos: ["shop-app"], claudeCode: true },
	));
