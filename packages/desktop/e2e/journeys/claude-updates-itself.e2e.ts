import {
	existsSync,
	mkdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, expect, inject, test } from "vitest";
import {
	inApp,
	openSettings,
	openSettingsSection,
	settingsText,
	until,
} from "../computer-project";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

// Claude Code that is too old for a listed model updates itself while no turn
// runs, and the next thread runs the new one; an update that fails leaves the
// old one working. The CLI is the journey's stand-in behind a small script that
// is laid out as Claude Code's own installer does (a link to a version folder)
// in the journey's own home, and the "newest version" comes from a server here:
// neither this computer's own `claude` nor npm is involved.

const OLD = "2.1.300";
const NEW = "2.1.358";
let registry: Server;
let registryUrl = "";
beforeAll(async () => {
	registry = createServer((_request, response) => {
		response.setHeader("content-type", "application/json");
		response.end(
			JSON.stringify({ name: "@anthropic-ai/claude-code", version: NEW }),
		);
	});
	await new Promise<void>((done) => registry.listen(0, "127.0.0.1", done));
	registryUrl = `http://127.0.0.1:${(registry.address() as AddressInfo).port}`;
});
afterAll(() => registry.close());

const file = (dir: string, name: string) => join(dir, "cli", name);
const read = (dir: string, name: string) =>
	existsSync(file(dir, name)) ? readFileSync(file(dir, name), "utf8") : "";

/** The old CLI in the journey's home, and what the app is told about it. */
function oldClaude(dir: string) {
	const real = join(dir, "home/.local/share/claude/versions", OLD);
	const link = join(dir, "home/.local/bin/claude");
	if (!existsSync(link)) {
		mkdirSync(join(real, ".."), { recursive: true });
		mkdirSync(join(link, ".."), { recursive: true });
		mkdirSync(join(dir, "cli"), { recursive: true });
		writeFileSync(file(dir, "version"), OLD);
		const at = JSON.stringify(join(dir, "cli"));
		writeFileSync(
			real,
			`#!/bin/sh
D=${at}
case "$1" in
  --version) echo "$(cat "$D/version") (Claude Code)"; exit 0;;
  update)
    echo "update" >> "$D/updates"
    if [ -e "$D/refuse" ]; then echo "EACCES: permission denied" >&2; exit 1; fi
    printf '${NEW}' > "$D/version"; exit 0;;
esac
echo "$(cat "$D/version")" >> "$D/runs"
exec ${JSON.stringify(join(dir, "bin", "claude"))} "$@"
`,
			{ mode: 0o755 },
		);
		symlinkSync(real, link);
	}
	return {
		YTIMESY_CLAUDE_BIN: link,
		YTIMESY_DEV_CLI_REGISTRY: registryUrl,
		YTIMESY_DEV_CLAUDE_AUTO_UPDATE_MS: "1000",
	};
}

async function claudeRow(app: Desktop) {
	const page = inApp(app);
	await openSettings(page);
	await openSettingsSection(page, "This computer");
	return () =>
		page.eval<string>(
			`document.querySelector('li[data-cli="claude"]')?.innerText ?? ''`,
		);
}
const lastRun = (dir: string) => read(dir, "runs").trim().split("\n").at(-1);

test("an old Claude Code updates itself between turns, and the next thread runs the new one", () =>
	journey(
		context,
		"claude-updates-itself",
		async (app) => {
			await app.addProjectFromFolder();
			await until("the update", async () =>
				read(app.dir, "version").startsWith(NEW),
			);
			expect(read(app.dir, "updates").trim()).toBe("update");

			const text = "Which version answers this?";
			const { chatId } = await app.startChat(text, { source: "claude-code" });
			await app.waitForReply(chatId, text);
			expect(lastRun(app.dir)).toBe(NEW);
			await until("the line that says so", () =>
				app.c.eval<boolean>(
					`document.body.innerText.includes('Claude Code updated to ${NEW}.')`,
					false,
				),
			);

			const row = await claudeRow(app);
			await until("the row", async () =>
				(await row()).includes(`${NEW} · Updated automatically`),
			);
			expect(await settingsText(inApp(app))).toContain(
				"ChatGPT and Grok threads run in ytimesy itself, so only Claude Code needs updating.",
			);
			await app.c.eval(
				`document.querySelector('[data-kind="cli-tools"]').scrollIntoView({ block: 'center' })`,
				false,
			);
			await app.shot("claude-updated-itself");
		},
		{ repos: ["shop-app"], claudeCode: true, env: oldClaude },
	));

test("an update waits for a running Claude turn; one that fails leaves the old version working and is not repeated", () =>
	journey(
		context,
		"claude-update-fails",
		async (app) => {
			await app.addProjectFromFolder();
			const first = "Keep going for a while";
			const release = app.model.hold(first);
			const { chatId } = await app.startChat(first, { source: "claude-code" });
			await app.waitForState(chatId, "running", 20_000);
			// Too old from here on (it was current while the chat started).
			writeFileSync(file(app.dir, "version"), OLD);
			await app.c.eval("window.ytimesyDesktop.local.cliTools.refresh()");
			await new Promise((done) => setTimeout(done, 5_000));
			expect(read(app.dir, "updates"), "no update under a turn").toBe("");
			release();
			await app.waitForReply(chatId, first);
			await until(
				"the update that fails",
				async () => read(app.dir, "updates").trim() === "update",
			);

			const text = "Does this still work?";
			const next = await app.startChat(text, { source: "claude-code" });
			await app.waitForReply(next.chatId, text);
			expect(lastRun(app.dir)).toBe(OLD);
			expect(read(app.dir, "updates").trim(), "tried once").toBe("update");

			const row = await claudeRow(app);
			await until("the button for a person", async () =>
				/Update available[\s\S]*Update/.test(await row()),
			);
		},
		{
			repos: ["shop-app"],
			claudeCode: true,
			env: (dir) => {
				const env = oldClaude(dir);
				writeFileSync(file(dir, "refuse"), "");
				writeFileSync(file(dir, "version"), NEW);
				return env;
			},
		},
	));
