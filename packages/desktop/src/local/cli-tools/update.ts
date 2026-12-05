/**
 * What ytimesy may run to update a CLI, and how. The commands are an
 * allow-list, one per tool and install method, with fixed arguments: nothing
 * the page sends reaches a command line (the page names only the tool).
 * Never sudo: a failed permission is reported with the command to run in a
 * terminal instead. A copy inside another app, or one whose install method
 * is not known, is never touched.
 */
import { type spawn as nodeSpawn, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CLI_INFO, type CliId } from "../../../../../src/domain/cli-tools.ts";
import { cleanEnv, type DetectedCli } from "./detect.ts";

export const UPDATE_TIMEOUT_MS = 5 * 60_000;

export type UpdatePlan =
	| {
			readonly kind: "run";
			readonly file: string;
			readonly args: readonly string[];
			/** The command as a person would type it (shown in the consent and on failure). */
			readonly display: string;
			/** Folders put first on PATH (the tool's own, so `env node` finds its node). */
			readonly pathFirst: readonly string[];
	  }
	| {
			readonly kind: "manual";
			/** One plain line: why ytimesy will not run it. */
			readonly reason: string;
			/** What to run in a terminal, when there is one. */
			readonly command?: string;
	  };

/** Homebrew names ytimesy may upgrade, by tool: nothing else reaches `brew`. */
const BREW_CASKS: Record<CliId, readonly string[]> = {
	claude: ["claude-code", "claude-code@latest"],
	codex: ["codex"],
	grok: [],
};
const BREW_FORMULAE: Record<CliId, readonly string[]> = {
	claude: [],
	codex: ["codex"],
	grok: [],
};
const CODEX_INSTALL_SCRIPT =
	"curl -fsSL https://chatgpt.com/codex/install.sh | sh";

/** The tools that update themselves with their own command. */
const OWN_UPDATE: Record<CliId, readonly string[] | null> = {
	claude: ["update"],
	codex: null,
	grok: ["update"],
};

function isRunnable(file: string) {
	try {
		fs.accessSync(file, fs.constants.X_OK);
		return fs.statSync(file).isFile();
	} catch {
		return false;
	}
}

/** Finds npm or brew: beside the tool first, then PATH, then the usual places. */
export function findTool(
	name: "npm" | "brew",
	input: {
		readonly beside: string;
		readonly env: NodeJS.ProcessEnv;
		readonly platform: NodeJS.Platform;
	},
	runnable: (file: string) => boolean = isRunnable,
): string | null {
	const delimiter = input.platform === "win32" ? ";" : ":";
	const folders = [
		...(name === "npm" ? [input.beside] : []),
		...(input.env.PATH ?? "").split(delimiter).filter(Boolean),
		"/opt/homebrew/bin",
		"/usr/local/bin",
		...(name === "brew" ? ["/home/linuxbrew/.linuxbrew/bin"] : []),
	];
	const file = input.platform === "win32" ? `${name}.exe` : name;
	for (const folder of folders) {
		const candidate = path.join(folder, file);
		if (runnable(candidate)) return candidate;
	}
	return null;
}

/** The app's own name in a path like `/Applications/Fake.app/Contents/...`. */
function appName(realPath: string) {
	return /([^/\\]+)\.app[/\\]/i.exec(realPath)?.[1] ?? "another app";
}

/** The Homebrew name in `/Caskroom/<name>/` or `/Cellar/<name>/`, when it is a plain one. */
function brewName(realPath: string, folder: "caskroom" | "cellar") {
	const name = new RegExp(`/${folder}/([^/]+)/`, "i").exec(
		realPath.replaceAll("\\", "/"),
	)?.[1];
	return name && /^[a-z0-9][a-z0-9@._+-]*$/.test(name) ? name : null;
}

/** The one update ytimesy may run for this copy, or why it may not. */
export function planUpdate(
	detected: DetectedCli,
	context: {
		readonly env: NodeJS.ProcessEnv;
		readonly platform?: NodeJS.Platform;
		readonly find?: typeof findTool;
	},
): UpdatePlan {
	const id = detected.id;
	const info = CLI_INFO[id];
	const platform = context.platform ?? process.platform;
	const find = context.find ?? findTool;
	const beside = path.dirname(detected.file);
	const tool = (name: "npm" | "brew") =>
		find(name, { beside, env: context.env, platform });
	switch (detected.method) {
		case "bundled":
			return {
				kind: "manual",
				reason: `This copy is part of ${appName(detected.realPath)}. Update it from that app.`,
			};
		case "native": {
			const own = OWN_UPDATE[id];
			if (!own)
				return {
					kind: "manual",
					reason: "ytimesy cannot update this copy. Run this in a terminal.",
					command: id === "codex" ? CODEX_INSTALL_SCRIPT : info.manualCommand,
				};
			return {
				kind: "run",
				file: detected.file,
				args: own,
				display: `${info.bin} ${own.join(" ")}`,
				pathFirst: [beside],
			};
		}
		case "npm": {
			const npm = tool("npm");
			const args = ["install", "-g", `${info.npmPackage}@latest`];
			if (!npm)
				return {
					kind: "manual",
					reason: "npm was not found. Run this in a terminal.",
					command: `npm ${args.join(" ")}`,
				};
			return {
				kind: "run",
				file: npm,
				args,
				display: `npm ${args.join(" ")}`,
				pathFirst: [path.dirname(npm), beside],
			};
		}
		case "homebrew": {
			const cask =
				detected.brew === "cask"
					? brewName(detected.realPath, "caskroom")
					: null;
			const formula =
				detected.brew === "formula"
					? brewName(detected.realPath, "cellar")
					: null;
			const args =
				cask && BREW_CASKS[id].includes(cask)
					? ["upgrade", "--cask", cask]
					: formula && BREW_FORMULAE[id].includes(formula)
						? ["upgrade", formula]
						: null;
			if (!args)
				return {
					kind: "manual",
					reason:
						"ytimesy does not know this Homebrew package. Update it with Homebrew.",
				};
			const brew = tool("brew");
			if (!brew)
				return {
					kind: "manual",
					reason: "Homebrew was not found. Run this in a terminal.",
					command: `brew ${args.join(" ")}`,
				};
			return {
				kind: "run",
				file: brew,
				args,
				display: `brew ${args.join(" ")}`,
				pathFirst: [path.dirname(brew)],
			};
		}
		default:
			return {
				kind: "manual",
				reason:
					"ytimesy cannot tell how this copy was installed. Update it the way you installed it.",
				command: info.manualCommand,
			};
	}
}

const ANSI = new RegExp(
	`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`,
	"g",
);

/** One short, plain line of a tool's output (colors and control characters gone). */
export function progressLine(text: string): string {
	return (
		text
			.replace(ANSI, "")
			// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes
			.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
			.trim()
			.slice(0, 120)
	);
}

export type UpdateRun = {
	readonly ok: boolean;
	/** Why it failed, in one plain line. */
	readonly reason?: string;
	/** The permission was refused (the command to run in a terminal is the answer). */
	readonly permission?: boolean;
};

/** Plain reason for a failed update, from what the command said. */
export function failureReason(input: {
	readonly code: number | null;
	readonly timedOut: boolean;
	readonly spawnError?: string;
	readonly output: readonly string[];
}): { reason: string; permission: boolean } {
	const text = input.output.join("\n");
	const permissionText =
		/EACCES|EPERM|permission denied|operation not permitted|not permitted/i;
	if (input.timedOut)
		return {
			reason: "The update took too long and was stopped.",
			permission: false,
		};
	if (
		input.spawnError === "EACCES" ||
		input.spawnError === "EPERM" ||
		permissionText.test(text)
	)
		return {
			reason: "Permission denied. ytimesy never uses sudo.",
			permission: true,
		};
	if (input.spawnError)
		return { reason: "The update command could not start.", permission: false };
	const last = [...input.output].reverse().find((line) => line.trim());
	return {
		reason: last
			? last.slice(0, 160)
			: `The update stopped with code ${input.code ?? "unknown"}.`,
		permission: false,
	};
}

/** Runs a planned update with its output streamed line by line. Never rejects. */
export function runUpdate(
	plan: Extract<UpdatePlan, { kind: "run" }>,
	input: {
		readonly env: NodeJS.ProcessEnv;
		readonly platform?: NodeJS.Platform;
		readonly onLine: (line: string) => void;
		readonly timeoutMs?: number;
		readonly spawn?: typeof nodeSpawn;
	},
): Promise<UpdateRun> {
	return new Promise((resolve) => {
		const output: string[] = [];
		let settled = false;
		let timedOut = false;
		const finish = (run: UpdateRun) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(run);
		};
		let child: ReturnType<typeof nodeSpawn> | undefined;
		const timer = setTimeout(() => {
			timedOut = true;
			child?.kill("SIGTERM");
			setTimeout(() => child?.kill("SIGKILL"), 3_000).unref();
			// A grandchild may hold the pipes open: the answer does not wait for them.
			const failed = failureReason({ code: null, timedOut: true, output });
			finish({ ok: false, reason: failed.reason, permission: false });
		}, input.timeoutMs ?? UPDATE_TIMEOUT_MS);
		try {
			child = (input.spawn ?? spawn)(plan.file, [...plan.args], {
				env: cleanEnv(input.env, plan.pathFirst, input.platform),
				stdio: ["ignore", "pipe", "pipe"],
				windowsHide: true,
				shell: false,
			});
		} catch (error) {
			const failed = failureReason({
				code: null,
				timedOut: false,
				spawnError: error instanceof Error ? error.message : "spawn failed",
				output,
			});
			return finish({
				ok: false,
				reason: failed.reason,
				permission: failed.permission,
			});
		}
		let spawnError: string | undefined;
		const take = (chunk: Buffer) => {
			for (const raw of chunk.toString("utf8").split(/[\r\n]+/)) {
				const line = progressLine(raw);
				if (!line) continue;
				output.push(line);
				if (output.length > 40) output.shift();
				input.onLine(line);
			}
		};
		const started = child;
		started.stdout?.on("data", take);
		started.stderr?.on("data", take);
		started.on("error", (error: NodeJS.ErrnoException) => {
			spawnError = error.code ?? "spawn failed";
			const failed = failureReason({
				code: null,
				timedOut,
				spawnError,
				output,
			});
			finish({
				ok: false,
				reason: failed.reason,
				permission: failed.permission,
			});
		});
		started.on("close", (code) => {
			if (code === 0 && !timedOut) return finish({ ok: true });
			const failed = failureReason({ code, timedOut, spawnError, output });
			finish({
				ok: false,
				reason: failed.reason,
				permission: failed.permission,
			});
		});
	});
}
