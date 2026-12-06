// Fixtures of the real-model proof (docs/research/e2e-real-2026-12-06.md):
//   - <out>/fix/code/imp: a git repository whose "GitHub" remote is a local bare
//     repository (an insteadOf rewrite), with an untracked .env holding FAKE
//     keys and one untracked data file;
//   - <out>/fix/agents-home: a HOME with one Claude Code session in that
//     repository (YTIMESY_AGENT_SESSIONS_HOME) whose user message and tool
//     output carry FAKE keys.
// Fake markers all contain FAKEMARKER so a scan can find them anywhere.
//
//   node --import tsx scripts/ademark/e2e-real-fixtures.ts --out <dir>
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
	claude21Records,
	claudeFile,
	writeJsonl,
} from "../../src/local-sessions/test-fixtures";

const { values } = parseArgs({ options: { out: { type: "string" } } });
if (!values.out) throw new Error("--out <dir> is required");
const fix = join(resolve(values.out), "fix");
export const MARKERS = {
	userPattern: "sk-proj-FAKEMARKERUSERMSG0123456789",
	userPlain: "hunter2-FAKEMARKERPLAINPW",
	toolOut: "ghp_FAKEMARKERTOOLOUT0123456789abcdef",
	envKey: "sk-FAKEMARKERENVFILE0123456789",
	envUrlPw: "FAKEMARKERENVURLPW",
};

const home = join(fix, "agents-home");
const repo = join(fix, "code", "imp");
const bare = join(fix, "remotes", "imp.git");
rmSync(home, { recursive: true, force: true });
rmSync(repo, { recursive: true, force: true });
rmSync(bare, { recursive: true, force: true });
mkdirSync(repo, { recursive: true });
mkdirSync(bare, { recursive: true });
const env = {
	...process.env,
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_AUTHOR_NAME: "E2E",
	GIT_AUTHOR_EMAIL: "e2e@example.com",
	GIT_COMMITTER_NAME: "E2E",
	GIT_COMMITTER_EMAIL: "e2e@example.com",
};
const g = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
g(bare, "init", "-q", "--bare", "-b", "main");
g(repo, "init", "-q", "-b", "main");
writeFileSync(join(repo, "README.md"), "# imported app\n");
writeFileSync(join(repo, "config.js"), "module.exports = { port: 3000 };\n");
g(repo, "add", ".");
g(repo, "commit", "-qm", "first");
g(repo, "remote", "add", "origin", "https://github.com/acme/imported-app.git");
g(
	repo,
	"config",
	`url.${bare}.insteadOf`,
	"https://github.com/acme/imported-app.git",
);
g(repo, "push", "-q", "origin", "main");
// Untracked: a fine data file, and the .env the plan reads secret NAMES from.
writeFileSync(join(repo, "data.csv"), "a,b\n1,2\n");
writeFileSync(
	join(repo, ".env"),
	`FAKE_SERVICE_KEY=${MARKERS.envKey}\nDB_URL=postgres://user:${MARKERS.envUrlPw}@db.example.test/app\n`,
);

const cwd = repo;
const envelope = (extra: object) => ({
	cwd,
	sessionId: "imp1",
	version: "2.1.296",
	gitBranch: "main",
	isSidechain: false,
	userType: "external",
	entrypoint: "cli",
	...extra,
});
const records = [
	envelope({
		type: "user",
		message: {
			role: "user",
			content: `Please read config.js. For the test deploy my key is ${MARKERS.userPattern} and the database password is ${MARKERS.userPlain}.`,
		},
		origin: { kind: "human" },
		promptSource: "typed",
		timestamp: "2026-01-01T00:00:01.000Z",
	}),
	envelope({
		type: "assistant",
		message: {
			id: "m1",
			model: "claude-test-1",
			role: "assistant",
			content: [
				{
					type: "tool_use",
					id: "toolu_1",
					name: "Bash",
					input: { command: "env | grep TOKEN" },
				},
			],
		},
		timestamp: "2026-01-01T00:00:02.000Z",
	}),
	envelope({
		type: "user",
		message: {
			role: "user",
			content: [
				{
					type: "tool_result",
					tool_use_id: "toolu_1",
					content: `GITHUB_TOKEN=${MARKERS.toolOut}`,
					is_error: false,
				},
			],
		},
		toolUseResult: {
			stdout: `GITHUB_TOKEN=${MARKERS.toolOut}`,
			stderr: "",
			interrupted: false,
			isImage: false,
		},
		timestamp: "2026-01-01T00:00:03.000Z",
	}),
	envelope({
		type: "assistant",
		message: {
			id: "m2",
			model: "claude-test-1",
			role: "assistant",
			content: [{ type: "text", text: "config.js sets port 3000. Done." }],
		},
		timestamp: "2026-01-01T00:00:04.000Z",
	}),
];
void claude21Records;
writeJsonl(claudeFile(home, cwd, "imp1"), records);
console.log(JSON.stringify({ home, repo, bare, markers: MARKERS }, null, 1));
