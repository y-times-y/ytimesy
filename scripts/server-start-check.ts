import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildClaudeBoxTools } from "./build-claude-box-tools";
import { buildTurnBox } from "./build-turn-box";
import { bootCheck } from "./origin-boot-check";
import { serverNode } from "./server-node";

/**
 * On every pull request: the web server's release, the agent servers'
 * program and the Claude runner's tools, built as a deploy builds them, load on the servers' own Node with
 * the packages a server installs. A deploy checks the same before it uploads
 * anything (origin-boot-check.ts), which is late to learn of it.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const node = serverNode(root);
const run = (command: string, args: string[]) =>
	execFileSync(command, args, { cwd: root, stdio: "inherit" });

run("pnpm", ["build:node"]);
run(process.execPath, ["--import", "tsx", "scripts/build-origin.ts"]);
const boxPrograms = [await buildTurnBox(), await buildClaudeBoxTools()];

const stage = mkdtempSync(join(tmpdir(), "ytimesy-server-start-"));
try {
	cpSync(join(root, ".output"), join(stage, "output"), { recursive: true });
	copyFileSync(
		join(root, ".ytimesy/origin/origin.mjs"),
		join(stage, "origin.mjs"),
	);
	for (const name of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"])
		copyFileSync(join(root, name), join(stage, name));
	bootCheck(stage, node);
} finally {
	rmSync(stage, { recursive: true, force: true });
}
// Loaded, not started: each starts only as the main module or when called.
for (const program of boxPrograms)
	execFileSync(
		node,
		[
			"--input-type=module",
			"-e",
			`await import(${JSON.stringify(pathToFileURL(program).href)});process.exit(0);`,
		],
		{ stdio: "inherit" },
	);
console.log(
	"The web, agent and Claude servers' programs load on the servers' Node.",
);
