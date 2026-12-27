import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	classifyInstall,
	cleanEnv,
	detectCli,
	npmPrefix,
	searchFolders,
	windowsLaunch,
} from "./detect.ts";

const roots: string[] = [];
const root = () => {
	const dir = fs.realpathSync.native(
		fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cli-detect-")),
	);
	roots.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of roots.splice(0))
		fs.rmSync(dir, { recursive: true, force: true });
});

function script(file: string, body: string) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

describe("classifyInstall", () => {
	const cases: [string, string, string][] = [
		["claude", "/Users/u/.local/share/claude/versions/2.1.3/claude", "native"],
		["claude", "/Users/u/.claude/local/node_modules/.bin/claude", "native"],
		["claude", "/opt/homebrew/Caskroom/claude-code/2.1.3/claude", "homebrew"],
		["codex", "/opt/homebrew/Cellar/codex/0.1.0/bin/codex", "homebrew"],
		[
			"codex",
			"/Users/u/.nvm/versions/node/v22/lib/node_modules/@openai/codex/bin/codex.js",
			"npm",
		],
		["grok", "/Applications/cmux.app/Contents/Resources/bin/grok", "bundled"],
		["grok", "/Users/u/.grok/bin/grok", "native"],
		[
			"codex",
			"/Users/u/.bun/install/global/node_modules/@openai/codex/x",
			"unknown",
		],
		["codex", "/somewhere/odd/codex", "unknown"],
	];
	it.each(cases)("%s at %s is %s", (id, realPath, method) => {
		expect(classifyInstall(id as "claude", realPath).method).toBe(method);
	});

	it("tells a Homebrew cask from a formula", () => {
		expect(
			classifyInstall("codex", "/opt/homebrew/Caskroom/codex/1/codex").brew,
		).toBe("cask");
		expect(
			classifyInstall("codex", "/opt/homebrew/Cellar/codex/1/bin/codex").brew,
		).toBe("formula");
	});
});

describe("cleanEnv", () => {
	it("keeps places and drops keys and tokens", () => {
		const env = cleanEnv({
			PATH: "/usr/bin",
			HOME: "/h",
			ANTHROPIC_API_KEY: "sk-ant",
			OPENAI_API_KEY: "sk",
			XAI_API_KEY: "xai",
			GITHUB_TOKEN: "ghp",
			npm_config_registry: "https://evil.example",
		});
		expect(Object.keys(env)).not.toContain("ANTHROPIC_API_KEY");
		expect(Object.keys(env)).not.toContain("OPENAI_API_KEY");
		expect(Object.keys(env)).not.toContain("XAI_API_KEY");
		expect(Object.keys(env)).not.toContain("GITHUB_TOKEN");
		expect(env.npm_config_registry).toBeUndefined();
		expect(env.HOME).toBe("/h");
		expect(env.PATH).toBe("/usr/bin");
	});

	it("puts the CLI's own folder first on PATH", () => {
		expect(cleanEnv({ PATH: "/usr/bin" }, ["/tools"], "linux").PATH).toBe(
			"/tools:/usr/bin",
		);
	});
});

describe("npmPrefix", () => {
	it("reads the environment, then .npmrc, and runs nothing", () => {
		expect(npmPrefix({ NPM_CONFIG_PREFIX: "/p" }, "/h")).toBe("/p");
		expect(npmPrefix({}, "/h", () => "registry=x\nprefix=~/.npm-g\n")).toBe(
			"/h/.npm-g",
		);
		expect(npmPrefix({}, "/h", () => "prefix=${HOME}/n\n")).toBe("/h/n");
		expect(
			npmPrefix({}, "/h", () => {
				throw new Error("none");
			}),
		).toBeNull();
	});
});

describe("searchFolders", () => {
	it("looks at Claude's own places before PATH, and at PATH first for the others", () => {
		const input = {
			env: { PATH: "/mine/bin" },
			home: "/h",
			platform: "linux" as const,
		};
		const claude = searchFolders("claude", input).folders;
		expect(claude.indexOf("/h/.claude/local")).toBeLessThan(
			claude.indexOf("/mine/bin"),
		);
		const codex = searchFolders("codex", input).folders;
		expect(codex[0]).toBe("/mine/bin");
		expect(codex).toContain("/opt/homebrew/bin");
		expect(codex).toContain("/usr/local/bin");
	});

	it.skipIf(process.platform === "win32")(
		"adds the npm prefix and apps' own bin folders",
		() => {
			const { folders } = searchFolders(
				"codex",
				{
					env: { NPM_CONFIG_PREFIX: "/np" },
					home: "/h",
					platform: "darwin",
				},
				(folder) =>
					folder === "/Applications" ? ["Zed.app", "notes.txt"] : [],
			);
			expect(folders).toContain("/np/bin");
			expect(folders).toContain("/Applications/Zed.app/Contents/Resources/bin");
			expect(folders.filter((f) => f.includes("notes"))).toEqual([]);
		},
	);

	it("puts the file the Claude route runs first", () => {
		const { extraFiles } = searchFolders("claude", {
			env: {},
			home: "/h",
			platform: "linux",
			claudeRouteBinary: "/custom/claude",
		});
		expect(extraFiles).toEqual(["/custom/claude"]);
		expect(
			searchFolders("claude", {
				env: {},
				home: "/h",
				claudeRouteBinary: "claude",
			}).extraFiles,
		).toEqual([]);
	});
});

// Mac and Linux installs, played by shell scripts; Windows' own are below.
describe.skipIf(process.platform === "win32")("detectCli", () => {
	it("finds the CLI on PATH, reads its version and classifies the real path", async () => {
		const dir = root();
		const real = path.join(
			dir,
			"lib",
			"node_modules",
			"@openai",
			"codex",
			"bin",
			"codex",
		);
		script(real, 'echo "codex-cli 0.150.0"');
		fs.mkdirSync(path.join(dir, "bin"));
		fs.symlinkSync(real, path.join(dir, "bin", "codex"));
		const found = await detectCli("codex", {
			env: { PATH: path.join(dir, "bin") },
			home: path.join(dir, "home"),
			platform: "darwin",
			usualFolders: [],
		});
		expect(found).toMatchObject({
			id: "codex",
			version: "0.150.0",
			method: "npm",
			realPath: real,
		});
	});

	it("finds a copy inside another app and calls it bundled", async () => {
		const dir = root();
		const bin = path.join(
			dir,
			"Fake.app",
			"Contents",
			"Resources",
			"bin",
			"grok",
		);
		script(bin, 'echo "grok 1.0.2"');
		const found = await detectCli("grok", {
			env: { PATH: path.dirname(bin) },
			home: path.join(dir, "home"),
			platform: "darwin",
			usualFolders: [],
		});
		expect(found).toMatchObject({ version: "1.0.2", method: "bundled" });
	});

	it("reads the home folder's native install", async () => {
		const dir = root();
		const home = path.join(dir, "home");
		const versions = path.join(
			home,
			".local",
			"share",
			"claude",
			"versions",
			"2.1.300",
		);
		script(versions, 'echo "2.1.300 (Claude Code)"');
		fs.mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
		fs.symlinkSync(versions, path.join(home, ".local", "bin", "claude"));
		const found = await detectCli("claude", {
			env: { PATH: "/nonexistent" },
			home,
			platform: "linux",
		});
		expect(found).toMatchObject({ version: "2.1.300", method: "native" });
	});

	it("uses the file the Claude route runs, ahead of everything else", async () => {
		const dir = root();
		const override = path.join(dir, "mine", "claude");
		script(override, 'echo "2.0.1 (Claude Code)"');
		const other = path.join(dir, "path", "claude");
		script(other, 'echo "9.9.9 (Claude Code)"');
		const found = await detectCli("claude", {
			env: { PATH: path.dirname(other) },
			home: path.join(dir, "home"),
			platform: "linux",
			usualFolders: [],
			claudeRouteBinary: override,
		});
		expect(found?.version).toBe("2.0.1");
	});

	it("is null when no copy is there", async () => {
		const dir = root();
		expect(
			await detectCli("codex", {
				env: { PATH: dir },
				home: path.join(dir, "home"),
				platform: "linux",
				usualFolders: [],
			}),
		).toBeNull();
	});

	it("keeps a copy that does not answer --version, as installed with no version", async () => {
		const dir = root();
		script(path.join(dir, "grok"), "exit 3");
		const found = await detectCli("grok", {
			env: { PATH: dir },
			home: path.join(dir, "home"),
			platform: "linux",
			usualFolders: [],
		});
		expect(found).toMatchObject({ version: null });
	});

	it("never passes keys or tokens to the CLI it starts", async () => {
		const dir = root();
		const out = path.join(dir, "seen.txt");
		script(
			path.join(dir, "codex"),
			`echo "$OPENAI_API_KEY|$ANTHROPIC_API_KEY|$XAI_API_KEY|$GITHUB_TOKEN" > "${out}"; echo "codex-cli 1.2.3"`,
		);
		await detectCli("codex", {
			env: {
				PATH: dir,
				OPENAI_API_KEY: "a",
				ANTHROPIC_API_KEY: "b",
				XAI_API_KEY: "c",
				GITHUB_TOKEN: "d",
			},
			home: path.join(dir, "home"),
			platform: "linux",
			usualFolders: [],
		});
		expect(fs.readFileSync(out, "utf8").trim()).toBe("|||");
	});

	it("gives up on a copy that hangs after five seconds", async () => {
		const dir = root();
		script(path.join(dir, "codex"), "sleep 30");
		const started = Date.now();
		const found = await detectCli("codex", {
			env: { PATH: dir },
			home: path.join(dir, "home"),
			platform: "linux",
			exec: ((
				_file: string,
				_args: string[],
				options: Record<string, unknown>,
				done: (...a: unknown[]) => void,
			) => {
				expect(options.timeout).toBe(5000);
				done(Object.assign(new Error("timeout"), { killed: true }), "", "");
			}) as never,
		});
		expect(found?.version).toBeNull();
		expect(Date.now() - started).toBeLessThan(3000);
	});
});

describe("Windows shims", () => {
	const shim = "C:\\Users\\Ann Lee\\AppData\\Roaming\\npm\\codex.cmd";
	it("starts a .cmd shim through cmd.exe (Node refuses to run it directly)", () => {
		const launch = windowsLaunch(shim, ["--version"], "win32", {
			ComSpec: "C:\\Windows\\System32\\cmd.exe",
		});
		expect(launch.file).toBe("C:\\Windows\\System32\\cmd.exe");
		expect(launch.args).toEqual(["/d", "/s", "/c", `""${shim}" --version"`]);
		expect(launch.verbatim).toBe(true);
	});
	it("leaves an .exe, and every file off Windows, alone", () => {
		expect(
			windowsLaunch("C:\\x\\claude.exe", ["--version"], "win32", {}),
		).toEqual({
			file: "C:\\x\\claude.exe",
			args: ["--version"],
			verbatim: false,
		});
		expect(
			windowsLaunch("/usr/bin/codex.cmd", ["--version"], "linux", {}),
		).toMatchObject({ file: "/usr/bin/codex.cmd", verbatim: false });
	});
	it("refuses an argument or path cmd.exe would read as syntax", () => {
		expect(() =>
			windowsLaunch(shim, ["--version", "&calc"], "win32", {}),
		).toThrow(/unsafe/);
		expect(() =>
			windowsLaunch("C:\\a%PATH%\\x.cmd", ["--version"], "win32", {}),
		).toThrow(/unsafe/);
	});
	it("finds a codex.cmd in the npm folder and runs it through cmd.exe", async () => {
		const dir = root();
		const npm = path.join(dir, "AppData", "Roaming", "npm");
		fs.mkdirSync(npm, { recursive: true });
		fs.writeFileSync(path.join(npm, "codex.cmd"), "@echo off\r\n");
		const calls: { file: string; args: readonly string[] }[] = [];
		const exec = ((
			file: string,
			args: string[],
			_options: unknown,
			done: (error: null, out: string, err: string) => void,
		) => {
			calls.push({ file, args });
			done(null, "codex-cli 0.150.0\n", "");
		}) as never;
		const found = await detectCli("codex", {
			env: {
				PATH: "",
				APPDATA: path.join(dir, "AppData", "Roaming"),
				ComSpec: "cmd.exe",
			},
			home: path.join(dir, "home"),
			platform: "win32",
			exec,
		});
		expect(found?.version).toBe("0.150.0");
		expect(found?.file.endsWith("codex.cmd")).toBe(true);
		expect(calls[0]?.file).toBe("cmd.exe");
		expect(calls[0]?.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
	});
});
