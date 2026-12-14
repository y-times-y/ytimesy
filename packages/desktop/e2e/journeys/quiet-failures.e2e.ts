import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey, type QuietFailureRow } from "../harness";

const context = inject("e2e");

// Quiet failures (docs/quiet-failures.md): when a person's action has no
// effect, the page reports it and the server stores a small event. One journey
// per watcher kind. Each breaks a control or the page on purpose (a broken
// handler, a send that never arrives, a view that shows the wrong place, an
// action that fails with a toast, a thrown error) and proves the failure is
// stored, after the same thing working was not.

/** A chat on this computer in the journey's folder, with its reply: the controls under test are on screen. */
async function chatWithReply(app: Desktop, text: string) {
	await app.allowUsageReports();
	await app.addProjectFromFolder();
	const chat = await app.startChat(text);
	await app.waitForReply(chat.chatId, text);
	return chat;
}

/** Nothing of these kinds was stored after `mark` (watch windows included). */
async function expectNoneSince(app: Desktop, mark: number, kinds: string[]) {
	const rows = (await app.quietFailuresSince(mark)).filter((row) =>
		kinds.includes(row.kind),
	);
	expect(rows, "quiet failures stored for a working control").toEqual([]);
}

/** A stored event carries the build, the client and its version, the route kind, and no ids or text. */
function expectRedacted(row: QuietFailureRow, chatId: string, words: string[]) {
	expect(row.client).toBe("desktop");
	expect(row.client_version).toMatch(/^[A-Za-z0-9._+-]+$/);
	expect(row.build).toBeTruthy();
	expect(row.route_kind).toMatch(/^\/[A-Za-z0-9_/:.$-]*$/);
	const stored = JSON.stringify(row);
	for (const secret of [chatId, ...words]) expect(stored).not.toContain(secret);
}

test("a control with no effect is reported (model picker, send); the same control working is not", () =>
	journey(
		context,
		"quiet-no-effect",
		async (app) => {
			const { chatId } = await chatWithReply(app, "Quiet first question");

			// Working: a model picked shows in the composer; a send shows in the chat.
			let mark = await app.quietFailureMark();
			await app.pickModel(1);
			await app.send("Quiet second question");
			await app.waitForReply(chatId, "Quiet second question");
			await delay(7000);
			await expectNoneSince(app, mark, ["no-effect", "send-undelivered"]);

			// Broken: the picker's choice does nothing.
			mark = await app.quietFailureMark();
			const repairPicker = await app.breakControl("[data-model-option]", [
				"click",
			]);
			await app.pickModel(0);
			const picked = await app.waitForQuietFailure(mark, {
				kind: "no-effect",
				control: "model-pick",
			});
			expectRedacted(picked, chatId, ["Quiet"]);
			await repairPicker();

			// Broken: Enter in the composer sends nothing.
			const repairSend = await app.breakControl(
				'.session-composer textarea, button.session-send[aria-label="Send"]',
				["keydown", "click"],
			);
			await app.typeAndEnter("Quiet lost message");
			const sent = await app.waitForQuietFailure(mark, {
				kind: "no-effect",
				control: "send",
			});
			expectRedacted(sent, chatId, ["Quiet lost message", "lost"]);
			await repairSend();
			await app.clearComposer();
		},
		{ repos: ["quiet-app"] },
	));

test("a send that shows but never reaches its chat is reported as undelivered; a delivered one is not", () =>
	journey(
		context,
		"quiet-send-undelivered",
		async (app) => {
			const { chatId } = await chatWithReply(app, "Quiet delivered one");
			const mark = await app.quietFailureMark();
			await delay(2000);
			await expectNoneSince(app, mark, ["send-undelivered"]);

			// Broken: the next message reaches neither the computer's runner nor
			// the server (both ways are held, as on a link that died).
			const release = await app.holdSends("Quiet never arrives");
			await app.typeAndEnter("Quiet never arrives");
			const row = await app.waitForQuietFailure(
				mark,
				{ kind: "send-undelivered", control: "send" },
				90_000,
			);
			expectRedacted(row, chatId, ["never arrives"]);
			await release();
		},
		{
			repos: ["quiet-send-app"],
			// The send held on purpose is refused when released: the journey's own doing.
			expectedToasts: [/^This chat could not be continued on this computer\./],
		},
	));

test("a chat that shows another place than the one held is reported; a matching one is not", () =>
	journey(
		context,
		"quiet-state-mismatch",
		async (app) => {
			const { chatId } = await chatWithReply(app, "Quiet place check");
			await app.openSidebar();
			const toggle = `document.querySelector('[data-kind=chat-place] [role=radio][data-option=device][aria-checked=true]')`;
			const mark = `document.querySelector('li.sidebar-chat-row[data-chat-id="${chatId}"] [data-meta=computer]')`;
			const end = Date.now() + 30_000;
			while (
				!(await app.c.eval<boolean>(`Boolean(${toggle} && ${mark})`, false))
			) {
				if (Date.now() > end)
					throw new Error(
						"The place toggle and the row's computer mark never both showed",
					);
				await delay(250);
			}
			const since = await app.quietFailureMark();
			await delay(7000);
			await expectNoneSince(app, since, ["state-mismatch"]);

			// Broken: the toggle shows Cloud while the chat is held on this computer.
			await app.c.eval(
				`(() => {
					const group = document.querySelector('[data-kind=chat-place] [role=radiogroup]');
					group.querySelector('[data-option=device]').setAttribute('aria-checked', 'false');
					group.querySelector('[data-option=cloud]').setAttribute('aria-checked', 'true');
				})()`,
				false,
			);
			const row = await app.waitForQuietFailure(since, {
				kind: "state-mismatch",
				field: "place",
			});
			expectRedacted(row, chatId, ["Quiet"]);
		},
		{ repos: ["quiet-place-app"] },
	));

test("an error toast is reported with the control used before it; a success toast is not", () =>
	journey(
		context,
		"quiet-error-toast",
		async (app) => {
			const { chatId } = await chatWithReply(app, "Quiet copy me");
			// Working: Copy last reply copies.
			await app.c.eval(
				`navigator.clipboard.writeText = () => Promise.resolve()`,
				false,
			);
			let mark = await app.quietFailureMark();
			await app.pressModShift("c");
			await delay(3000);
			await expectNoneSince(app, mark, ["error-toast"]);

			// Broken: the clipboard refuses, the page shows an error toast.
			await app.c.eval(
				`navigator.clipboard.writeText = () => Promise.reject(new Error('refused'))`,
				false,
			);
			mark = await app.quietFailureMark();
			await app.pressModShift("c");
			const row = await app.waitForQuietFailure(mark, { kind: "error-toast" });
			expectRedacted(row, chatId, ["clipboard", "Couldn't", "Quiet"]);
		},
		{
			repos: ["quiet-toast-app"],
			// The clipboard refuses on purpose: the error toast is what this journey tests.
			expectedToasts: [/^Couldn't copy to the clipboard\./],
		},
	));

test("a page error after load is reported by class only; a quiet page reports nothing", () =>
	journey(
		context,
		"quiet-page-error",
		async (app) => {
			const { chatId } = await chatWithReply(app, "Quiet errors");
			const mark = await app.quietFailureMark();
			await delay(3000);
			await expectNoneSince(app, mark, ["page-error"]);

			await app.c.eval(
				`setTimeout(() => { throw new TypeError('secret detail /Users/someone/code') }, 0)`,
				false,
			);
			const row = await app.waitForQuietFailure(mark, { kind: "page-error" });
			expect(row.error_class).toBe("TypeError");
			expectRedacted(row, chatId, ["secret detail", "/Users"]);
			// Thrown on purpose: not one of the journey's own problems.
			app.pageErrors.length = 0;
		},
		{ repos: ["quiet-error-app"] },
	));

test("a failed tool call on this computer is reported by its tool and reason, never its output; a working call is not", () =>
	journey(
		context,
		"quiet-tool-failed",
		async (app) => {
			await app.allowUsageReports();
			await app.addProjectFromFolder();
			const ok = "Quiet read the readme";
			const broken = "Quiet read the missing file";
			const missing = "missing-quietsecret-notes.md";
			app.model.script = (request) => {
				const read = (path: string) =>
					request.toolsSince === 0
						? { tool: { name: "read", input: { path } } }
						: undefined;
				if (request.lastUser.includes(broken)) return read(missing);
				if (request.lastUser.includes(ok)) return read("README.md");
				return undefined;
			};
			let mark = await app.quietFailureMark();
			const { chatId } = await app.startChat(ok);
			await app.waitForReply(chatId, ok, 90_000);
			const offered = app.model.requestsFor(ok)[0]?.tools ?? [];
			expect(offered, "the chat offers the read tool").toContain("read");
			await delay(3000);
			await expectNoneSince(app, mark, ["tool-failed"]);

			mark = await app.quietFailureMark();
			await app.send(broken);
			await app.waitForReply(chatId, broken, 90_000);
			const row = await app.waitForQuietFailure(mark, {
				kind: "tool-failed",
				control: "tool:read",
			});
			expect(row.field).toBe("not-found");
			expect(row.route_kind).toBe("desktop:runner");
			expect(row.client).toBe("desktop");
			const stored = JSON.stringify(row);
			for (const secret of [chatId, "quietsecret", "missing", "README"])
				expect(stored).not.toContain(secret);
		},
		{ repos: ["quiet-tool-app"] },
	));
