import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { MANAGED_GIT_BOT } from "#/domain/managed-git-bot";
import { forkBaseScript, writerExportScript } from "./subagent-writer";

/**
 * A helper's fork on the user's own computer is a worktree of the user's
 * repository: its scripts must not write the user's git configuration (the
 * managed setup would put the bot's identity and hooks into the repository,
 * and the chat's own commit would then be authored by the bot).
 */
const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function computer(identity: string) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "fork-local-")));
	dirs.push(root);
	writeFileSync(join(root, "gitconfig"), identity);
	const env = {
		...process.env,
		HOME: root,
		GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
	} as NodeJS.ProcessEnv;
	for (const key of [
		"GIT_AUTHOR_NAME",
		"GIT_AUTHOR_EMAIL",
		"GIT_COMMITTER_NAME",
		"GIT_COMMITTER_EMAIL",
		"EMAIL",
	])
		delete env[key];
	const cwd = join(root, "repo");
	mkdirSync(cwd);
	const sh = (script: string) =>
		execFileSync("sh", ["-c", script], { encoding: "utf8", env });
	sh(
		`cd ${cwd} && git init -q -b main && echo one > a.txt && git add -A && git -c user.name=Setup -c user.email=s@example.com commit -q -m init`,
	);
	return { root, cwd, sh };
}

const log = (sh: (s: string) => string, cwd: string) =>
	sh(`cd ${cwd} && git log -1 --format='%an <%ae>|%cn <%ce>'`).trim();
const BOT = `${MANAGED_GIT_BOT.name} <${MANAGED_GIT_BOT.email}>`;

it("a local fork's base and export commits leave the repository's git config alone and are authored by the computer's identity, committed by the bot, trailer once", () => {
	const { root, cwd, sh } = computer(
		"[user]\n\tname = Ada\n\temail = ada@example.com\n",
	);
	const base = sh(forkBaseScript(cwd, { local: true }))
		.trim()
		.split(/\s+/);
	expect(log(sh, cwd)).toBe(`Ada <ada@example.com>|${BOT}`);
	writeFileSync(join(cwd, "b.txt"), "two\n");
	sh(
		writerExportScript({
			cwd,
			label: "w1",
			base: base.at(-1) as string,
			parentHead: base.at(-2) as string,
			outDir: join(root, "out"),
			local: true,
		}),
	);
	expect(log(sh, cwd)).toBe(`Ada <ada@example.com>|${BOT}`);
	const message = sh(`cd ${cwd} && git log -1 --format=%B`);
	expect(message.match(/Co-authored-by/g)).toHaveLength(1);
	// Nothing was written to the repository's own configuration.
	const local = sh(`cd ${cwd} && git config --local --list`);
	expect(local).not.toMatch(/user\.|hookspath/i);
	expect(sh(`cd ${cwd} && git config --get user.name`).trim()).toBe("Ada");
});

it("a local fork on a computer with no git identity is authored by the bot (the last resort)", () => {
	const { cwd, sh } = computer("");
	sh(forkBaseScript(cwd, { local: true }));
	expect(log(sh, cwd)).toBe(`${BOT}|${BOT}`);
	expect(sh(`cd ${cwd} && git config --local --list`)).not.toMatch(
		/user\.|hookspath/i,
	);
});
