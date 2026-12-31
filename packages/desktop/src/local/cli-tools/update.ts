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
import os from "node:os";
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
			/** Set over the cleaned environment. */
			readonly env?: Readonly<Record<string, string>>;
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
};

/** The tools that update themselves with their own command. */
const OWN_UPDATE: Record<CliId, readonly string[]> = {
	claude: ["update"],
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

/** The Homebrew name in `/Caskroom/<name>/`, when it is a plain one. */
function brewName(realPath: string) {
	const name = /\/caskroom\/([^/]+)\//i.exec(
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
			// `claude update` of this older kind removes the launcher of a newer install.
			if (/\/\.claude\/local\//.test(detected.realPath.replaceAll("\\", "/")))
				return {
					kind: "manual",
					reason: "This is an older kind of install. Run this in a terminal.",
					command: info.manualCommand,
				};
			return {
				kind: "run",
				env: NO_OTHER_COPIES,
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
				detected.brew === "cask" ? brewName(detected.realPath) : null;
			const args =
				cask && BREW_CASKS[id].includes(cask)
					? ["upgrade", "--cask", cask]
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

type RunPlan = Extract<UpdatePlan, { kind: "run" }>;

/**
 * Claude Code's own commands clear away other copies: `claude install` runs
 * `npm uninstall -g @anthropic-ai/claude-code` (read in 2.1.112 and 2.1.321;
 * `claude update` of its own install does not). ytimesy never runs `install`,
 * and an update runs where npm's global folder is an empty one, so a later
 * version that cleans up more still finds nothing of the person's.
 */
const EMPTY_PREFIX = path.join(os.tmpdir(), "ytimesy-no-npm-copies");
const NO_OTHER_COPIES = {
	npm_config_prefix: EMPTY_PREFIX,
	// npm reads both spellings, and the person may have set this one.
	NPM_CONFIG_PREFIX: EMPTY_PREFIX,
};

export type AutoPlan = {
	/** Done first, with the working copy untouched: a failed download changes nothing. */
	readonly before?: RunPlan;
	readonly update: RunPlan;
	/** Puts the old version back if the update left none that runs: npm again, or the link to the old file. */
	readonly restore?: RunPlan;
	readonly relink?: { readonly link: string; readonly target: string };
	/** For the person, if nothing brought a working copy back. */
	readonly repair: string;
	/** The file is replaced in place: for a moment there is none. */
	readonly inPlace: boolean;
};

const PLAIN_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * The same allow-list, for an update nobody watches. npm removes the old copy
 * before it downloads the new one (measured: no `claude` for 6 s, as long as
 * the download takes), so the download goes first and the swap is 1.3 s. It
 * installs into the very folder the copy is in, and only where this user may
 * write. Its own installer only where the launcher is the link it made.
 * Homebrew is left to the person: what a failed upgrade leaves was not proven,
 * and the old version cannot be put back. Null: leave it to the person.
 */
export function planAutoUpdate(
	detected: DetectedCli,
	context: Parameters<typeof planUpdate>[1] & {
		readonly latest: string;
		readonly arch?: string;
		readonly writable?: (folder: string) => boolean;
	},
): AutoPlan | null {
	const plan = planUpdate(detected, context);
	if (plan.kind !== "run" || !PLAIN_VERSION.test(context.latest)) return null;
	if (
		detected.method === "native" &&
		detected.file !== detected.realPath &&
		detected.realPath.includes("/.local/share/claude/versions/")
	)
		return {
			update: plan,
			relink: { link: detected.file, target: detected.realPath },
			repair: "curl -fsSL https://claude.ai/install.sh | bash",
			inPlace: false,
		};
	if (detected.method !== "npm") return null;
	const { npmPackage } = CLI_INFO[detected.id];
	const at = detected.realPath.indexOf(`/lib/node_modules/${npmPackage}/`);
	if (at <= 0) return null;
	const prefix = detected.realPath.slice(0, at);
	const writable =
		context.writable ??
		((folder) => {
			try {
				fs.accessSync(folder, fs.constants.W_OK);
				return true;
			} catch {
				return false;
			}
		});
	if (
		!writable(path.join(prefix, "lib", "node_modules")) ||
		!writable(path.join(prefix, "bin"))
	)
		return null;
	const step = (args: readonly string[]): RunPlan => ({
		...plan,
		args,
		display: `npm ${args.join(" ")}`,
	});
	const install = (version: string) =>
		step([
			"install",
			"-g",
			"--prefix",
			prefix,
			"--prefer-offline",
			`${npmPackage}@${version}`,
		]);
	const platform = `${npmPackage}-${context.platform ?? process.platform}-${context.arch ?? process.arch}`;
	return {
		before: step([
			"cache",
			"add",
			`${npmPackage}@${context.latest}`,
			`${platform}@${context.latest}`,
		]),
		update: install(context.latest),
		repair: `npm install -g --prefix ${/^[\w@%+=:,./-]+$/.test(prefix) ? prefix : `'${prefix.replaceAll("'", "'\\''")}'`} ${npmPackage}@latest`,
		...(detected.version && PLAIN_VERSION.test(detected.version)
			? { restore: install(detected.version) }
			: {}),
		inPlace: true,
	};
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
		/**
		 * It goes on if the app quits meanwhile: npm stopped between removing the
		 * old copy and placing the new one would leave no `claude` at all. No
		 * pipes (they would break with the app), so no lines either.
		 */
		readonly outlivesApp?: boolean;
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
				env: {
					...cleanEnv(input.env, plan.pathFirst, input.platform),
					...plan.env,
				},
				stdio: input.outlivesApp ? "ignore" : ["ignore", "pipe", "pipe"],
				detached: input.outlivesApp === true,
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
