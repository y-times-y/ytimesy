import type { ExampleMod } from "./examples";

/**
 * Example full-access plugins (desktop only), shown under Full-access
 * plugins in Settings, Mods. Adding one adds its files; it still runs only
 * after the person allows plugins and allows it.
 */
const manifest = (value: Record<string, unknown>) =>
	`${JSON.stringify({ version: "1.0.0", api: 1, kind: "plugin", node: "plugin.js", ...value }, null, 2)}\n`;

const testRunner: ExampleMod = {
	id: "test-runner",
	name: "Test runner",
	line: "A tool that runs the project's tests and sums up the failures.",
	files: {
		"mod.json": manifest({
			id: "test-runner",
			name: "Test runner",
			description:
				"run_tests: runs the project's test command and summarizes failures.",
		}),
		"plugin.js": `const { execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

function testCommand(cwd) {
	const has = (file) => fs.existsSync(path.join(cwd, file));
	if (has("package.json")) {
		const scripts = JSON.parse(fs.readFileSync(path.join(cwd, "package.json"), "utf8")).scripts || {};
		if (scripts.test) return ["npm", ["test", "--silent"]];
	}
	if (has("pyproject.toml") || has("pytest.ini")) return ["pytest", ["-q"]];
	if (has("go.mod")) return ["go", ["test", "./..."]];
	if (has("Cargo.toml")) return ["cargo", ["test", "--quiet"]];
	return null;
}

const FAILURE = /(fail|error|✗|×|panic)/i;

exports.activate = (ytimesy) => {
	ytimesy.tools.register({
		name: "run_tests",
		description: "Runs this project's test command (npm test, pytest, go test or cargo test) and returns the result with the failing lines first.",
		inputSchema: { type: "object", properties: {} },
		run: (_input, context) =>
			new Promise((resolve) => {
				const cwd = context && context.cwd;
				if (!cwd) return resolve("No project folder for this chat.");
				const command = testCommand(cwd);
				if (!command) return resolve("No test command found (package.json test script, pytest, go.mod or Cargo.toml).");
				execFile(command[0], command[1], { cwd, timeout: 110000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
					const lines = (String(stdout) + "\\n" + String(stderr)).split("\\n");
					const failing = lines.filter((line) => FAILURE.test(line)).slice(0, 40);
					const outcome = error ? "Tests failed (exit " + (error.code ?? "?") + ")." : "Tests passed.";
					resolve([outcome, "", "Failing lines:", ...(failing.length ? failing : ["none"]), "", "Last lines:", ...lines.slice(-15)].join("\\n"));
				});
			}),
	});
};
`,
	},
};

const todoFinder: ExampleMod = {
	id: "todo-finder",
	name: "TODO finder",
	line: "A tool that lists TODO and FIXME notes in the project.",
	files: {
		"mod.json": manifest({
			id: "todo-finder",
			name: "TODO finder",
			description: "find_todos: TODO, FIXME and HACK notes in the project.",
		}),
		"plugin.js": `const fs = require("node:fs");
const path = require("node:path");

const SKIP = new Set([".git", "node_modules", "dist", "build", ".next", "target"]);
const NOTE = /\\b(TODO|FIXME|HACK)\\b.*/;

function walk(dir, found) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (found.length >= 100 || SKIP.has(entry.name) || entry.name.startsWith(".")) continue;
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) walk(full, found);
		else if (entry.isFile() && fs.statSync(full).size < 512 * 1024) {
			fs.readFileSync(full, "utf8").split("\\n").forEach((line, i) => {
				const note = NOTE.exec(line);
				if (note && found.length < 100) found.push(full + ":" + (i + 1) + "  " + note[0].trim().slice(0, 120));
			});
		}
	}
}

exports.activate = (ytimesy) => {
	ytimesy.tools.register({
		name: "find_todos",
		description: "Lists TODO, FIXME and HACK notes in this project's files (100 at most).",
		inputSchema: { type: "object", properties: {} },
		run: (_input, context) => {
			const cwd = context && context.cwd;
			if (!cwd) return "No project folder for this chat.";
			const found = [];
			walk(cwd, found);
			return found.length ? found.map((line) => path.relative(cwd, line.split(":")[0]) + line.slice(line.indexOf(":"))).join("\\n") : "No TODO, FIXME or HACK notes.";
		},
	});
};
`,
	},
};

const turnLog: ExampleMod = {
	id: "turn-log",
	name: "Turn log",
	line: "Keeps a local log of every turn, and a tool to read it.",
	files: {
		"mod.json": manifest({
			id: "turn-log",
			name: "Turn log",
			description:
				"Logs each turn on this computer; recent_turns reads the log.",
		}),
		"plugin.js": `const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const LOG = path.join(os.homedir(), ".ytimesy-turn-log.jsonl");
const started = new Map();

exports.activate = (ytimesy) => {
	ytimesy.hooks.on("turn.started", ({ chatId }) => started.set(chatId, Date.now()));
	ytimesy.hooks.on("turn.finished", ({ chatId, outcome }) => {
		const at = Date.now();
		const seconds = started.has(chatId) ? (at - started.get(chatId)) / 1000 : null;
		started.delete(chatId);
		fs.appendFileSync(LOG, JSON.stringify({ at: new Date(at).toISOString(), chatId, outcome, seconds }) + "\\n");
	});
	ytimesy.tools.register({
		name: "recent_turns",
		description: "The last 20 turns on this computer: when, which chat, how it ended and how long it took.",
		inputSchema: { type: "object", properties: {} },
		run: () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, "utf8").trim().split("\\n").slice(-20).join("\\n") : "No turns logged yet."),
	});
};
`,
	},
};

export const PLUGIN_EXAMPLES: readonly ExampleMod[] = [
	testRunner,
	todoFinder,
	turnLog,
];
