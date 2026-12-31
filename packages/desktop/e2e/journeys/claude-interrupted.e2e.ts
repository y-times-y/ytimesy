import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

// Claude Code on this computer: while it thought or wrote a long command the
// chat only said "Working on it…", over a minute at times; and when something
// outside the app interrupted it, the turn ended with "Claude Code stopped
// (exit 0).". It says what it is doing, and goes on by itself once.

const page = (app: Desktop) =>
	app.c.eval<string>("document.body.innerText", false);

async function until(what: string, probe: () => Promise<boolean> | boolean) {
	const end = Date.now() + 45_000;
	while (!(await probe())) {
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(50);
	}
}

function gate() {
	let open: () => void = () => undefined;
	const opened = new Promise<void>((done) => {
		open = done;
	});
	return { open: () => open(), opened };
}

test("Claude Code says what it is doing while it thinks and writes a command", () =>
	journey(
		context,
		"claude-live-step",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("What is in this folder?", {
				source: "claude-code",
			});
			await app.waitForReply(chatId, "What is in this folder?");

			const ask = "Write the long script";
			const thought = gate();
			const written = gate();
			const script = `cat <<'EOF' > a.txt\n${"line\n".repeat(40)}EOF`;
			app.model.script = (asked) => {
				if (!asked.lastUser.includes(ask)) return undefined;
				return asked.toolsSince
					? { text: "Written.", until: thought.opened }
					: {
							tool: {
								name: "Bash",
								input: { command: "sleep 1", why: script },
							},
							rest: written.opened,
						};
			};
			await app.send(ask);
			await until("the command being written", async () =>
				/Writing a command, \d+ lines/.test(await page(app)),
			);
			await app.shot("claude-live-step-writing");
			written.open();
			await until("the thinking, counted", async () =>
				/Thinking, \d+s/.test(await page(app)),
			);
			expect(await page(app)).not.toContain("Writing a command");
			await app.shot("claude-live-step-thinking");
			thought.open();
			await until("the answer", async () =>
				(await page(app)).includes("Written."),
			);
			await app.waitForState(chatId, "idle", 15_000);
			expect(await page(app)).not.toMatch(/Thinking|Working on it/);
			const { toasts, pageErrors } = await app.problems();
			expect(toasts).toEqual([]);
			expect(pageErrors).toEqual([]);
		},
		{ repos: ["shop-app"], claudeCode: true },
	));

test("an interrupted Claude Code goes on by itself once, then offers Continue", () =>
	journey(
		context,
		"claude-interrupted",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("What is in this folder?", {
				source: "claude-code",
			});
			await app.waitForReply(chatId, "What is in this folder?");

			// Never ends by itself: it runs until something ends Claude Code.
			const forever = {
				tool: { name: "Bash", input: { command: "make all" } },
			};
			const picked = "You were cut off";
			const running = () =>
				until("the command to run", async () =>
					app.c.eval<boolean>(
						`Boolean(document.querySelector('[data-kind="commandExecution"][data-live="true"], [data-kind="dynamicToolCall"][data-live="true"]')) || document.body.innerText.includes("make all")`,
						false,
					),
				);
			app.model.script = (asked) =>
				asked.lastUser.includes(picked)
					? { text: "The build is done." }
					: asked.lastUser.includes("Build it now")
						? forever
						: undefined;
			await app.send("Build it now");
			await running();
			await delay(500);
			expect(app.interruptClaudeCode()).toBeGreaterThan(0);
			await until("the answer after the interruption", async () =>
				(await page(app)).includes("The build is done."),
			);
			await app.waitForState(chatId, "idle", 15_000);
			await app.shot("claude-interrupted-picked-up");
			expect(await page(app)).not.toContain("exit 0");

			// Interrupted, and again after it went on: the person decides.
			const before = app.model.requests.length;
			const asks = () =>
				app.model.requests
					.slice(before)
					.filter((asked) => asked.lastUser.includes(picked)).length;
			app.model.script = (asked) =>
				asked.lastUser.includes("Continue where you left off")
					? { text: "Now it is built." }
					: asked.lastUser.includes("Build it twice") ||
							asked.lastUser.includes(picked)
						? forever
						: undefined;
			await app.send("Build it twice");
			await until("the first run", () => app.model.requests.length > before);
			await delay(1_000);
			app.interruptClaudeCode();
			await until("the second run", () => asks() === 1);
			await delay(1_000);
			app.interruptClaudeCode();
			await until("the plain line", async () =>
				(await page(app)).includes("Claude Code was interrupted."),
			);
			await app.waitForState(chatId, "idle", 15_000).catch(() => undefined);
			const button = `[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === "Continue")`;
			await until("the Continue button", () =>
				app.c.eval<boolean>(`Boolean(${button})`, false),
			);
			await app.shot("claude-interrupted-continue");
			expect(asks(), "went on by itself once").toBe(1);
			await app.c.eval(`${button}.click()`, false);
			await until("the answer after Continue", async () =>
				(await page(app)).includes("Now it is built."),
			);
			await until("the button to go", () =>
				app.c.eval<boolean>(`!${button}`, false),
			);
			const { toasts, pageErrors } = await app.problems();
			expect(toasts).toEqual([]);
			expect(pageErrors).toEqual([]);
		},
		{ repos: ["shop-app"], claudeCode: true },
	));
