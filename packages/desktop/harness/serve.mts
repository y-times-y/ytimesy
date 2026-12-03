/**
 * The desktop app against a stand-in ytimesy, for seeing the local hand-off
 * work in the real window without an account or a database:
 *
 *   node --import tsx packages/desktop/harness/serve.mts
 *
 * It makes a throwaway home folder with a Git repository (its "GitHub" remote
 * is a local bare repository) and a Claude Code session in it, serves the real
 * "Continue your agent session" card (Vite) with the CLI's stand-in server
 * behind /api/local-import (the app's own request schemas and plan), and
 * opens the desktop app on it with that home. Nothing leaves this machine.
 */
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, type Plugin } from "vite";
import {
	claudeFile,
	writeJsonl,
} from "../../../src/local-sessions/test-fixtures.ts";
import {
	type FakeServer,
	startFakeServer,
} from "../../ytimesy-cli/src/test-server.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.HARNESS_PORT ?? 5199);

// ---- a throwaway computer: home, repository, remote, session ---------------

const base = fs.realpathSync(
	fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-desktop-harness-")),
);
const home = path.join(base, "home");
const repo = path.join(home, "code", "parser");
const remote = path.join(base, "remotes", "parser.git");
fs.mkdirSync(repo, { recursive: true });
fs.writeFileSync(
	path.join(base, "gitconfig"),
	`[user]\n\tname = Harness\n\temail = harness@example.com\n[init]\n\tdefaultBranch = main\n[url "${remote}"]\n\tinsteadOf = https://github.com/acme/parser.git\n`,
);
const childEnv: Record<string, string> = {
	...(process.env as Record<string, string>),
	HOME: home,
	GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
	GIT_CONFIG_NOSYSTEM: "1",
};
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env: childEnv, stdio: "pipe" });
git(base, "init", "--bare", "--quiet", remote);
git(repo, "init", "--quiet");
fs.mkdirSync(path.join(repo, "src"));
fs.writeFileSync(path.join(repo, "src", "parse.ts"), "export const v = 1;\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");
git(repo, "remote", "add", "origin", "https://github.com/acme/parser.git");
git(repo, "push", "--quiet", "origin", "main");
fs.writeFileSync(path.join(repo, "src", "parse.ts"), "export const v = 2;\n");
fs.writeFileSync(path.join(repo, "TODO.md"), "- wire the tokenizer\n");
fs.writeFileSync(path.join(repo, ".env"), "OPENAI_API_KEY=sk-harness\nPORT=3000\n");
writeJsonl(claudeFile(home, repo, "harness-session"), [
	{
		type: "user",
		cwd: repo,
		sessionId: "harness-session",
		gitBranch: "main",
		uuid: "u1",
		message: { role: "user", content: "Make the parser handle nested lists" },
		timestamp: new Date(Date.now() - 3_600_000).toISOString(),
	},
	{
		type: "assistant",
		cwd: repo,
		sessionId: "harness-session",
		uuid: "a1",
		message: {
			id: "m1",
			role: "assistant",
			model: "claude-test-1",
			content: [{ type: "text", text: "Nested lists now parse; tests pass." }],
		},
		timestamp: new Date(Date.now() - 3_500_000).toISOString(),
	},
]);

// ---- the stand-in ytimesy: one fake server per import code ------------------

let fake: FakeServer | null = null;
let importId = randomUUID();
const projectId = randomUUID();

async function newImport() {
	await fake?.close();
	const code = `YTM-${Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[01ILO]/g, "A")}-HARN-ESSX`;
	fake = await startFakeServer({
		code,
		owner: "acme",
		projects: [{ id: projectId, name: "parser", repositories: ["acme/parser"] }],
		reachable: new Map([["acme/parser", true]]),
		remotes: new Map([["acme/parser", remote]]),
	});
	importId = randomUUID();
	return {
		importId,
		code,
		prompt: `npx -y ytimesy@latest continue --code ${code}`,
		expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
	};
}

function status() {
	const routes = fake?.calls.map((call) => call.route) ?? [];
	const done = routes.includes("finish");
	return {
		id: importId,
		status: done
			? "ready"
			: routes.includes("sessions")
				? "importing"
				: routes.includes("start")
					? "connected"
					: "waiting",
		sessionsPlanned: 1,
		sessionsImported: fake?.sessions.size ?? 0,
		projectId: done ? projectId : null,
		sessionId: done ? randomUUID() : null,
		message: null,
	};
}

function json(response: ServerResponse, body: unknown) {
	response.setHeader("content-type", "application/json");
	response.end(JSON.stringify(body));
}

async function proxy(request: IncomingMessage, response: ServerResponse) {
	if (!fake) {
		response.statusCode = 410;
		return json(response, { error: "No import yet." });
	}
	const target = new URL(request.url ?? "/", fake.url);
	const forwarded = http.request(
		target,
		{ method: request.method, headers: request.headers },
		(answer) => {
			response.writeHead(answer.statusCode ?? 500, answer.headers);
			answer.pipe(response);
		},
	);
	request.pipe(forwarded);
}

const harnessRoutes: Plugin = {
	name: "ytimesy-desktop-harness",
	configureServer(server) {
		server.middlewares.use((request, response, next) => {
			const url = request.url ?? "";
			if (url.startsWith("/api/local-import/"))
				return void proxy(request, response);
			if (url === "/harness/new-import")
				return void newImport().then((body) => json(response, body));
			if (url.startsWith("/harness/status")) return json(response, status());
			next();
		});
	},
};

// ---- the page, and the app on it ---------------------------------------------

const vite = await createServer({
	configFile: false,
	root: here,
	server: {
		port: PORT,
		strictPort: true,
		host: "127.0.0.1",
		// The card's sources are in the repository's src/.
		fs: { allow: [path.resolve(here, "../../..")] },
	},
	resolve: {
		alias: [
			{ find: /^#\/(.*)$/, replacement: path.resolve(here, "../../../src/$1") },
			{
				find: /^.*\/local-import\.fn$/,
				replacement: path.join(here, "server-fns.ts"),
			},
			{
				find: "@tanstack/react-start",
				replacement: path.join(here, "react-start.ts"),
			},
		],
	},
	plugins: [harnessRoutes],
	logLevel: "warn",
});
await vite.listen();
const appUrl = `http://localhost:${PORT}`;
console.log(`Harness page: ${appUrl}  (home: ${home})`);

if (process.env.HARNESS_NO_APP !== "1") {
	const desktop = path.resolve(here, "..");
	const electron = path.join(desktop, "node_modules", ".bin", "electron");
	const extra = process.env.HARNESS_ELECTRON_ARGS?.split(" ").filter(Boolean) ?? [];
	const app = spawn(electron, [desktop, `--app-url=${appUrl}`, ...extra], {
		env: childEnv,
		stdio: "inherit",
	});
	app.on("exit", async () => {
		await fake?.close();
		await vite.close();
		process.exit(0);
	});
}
