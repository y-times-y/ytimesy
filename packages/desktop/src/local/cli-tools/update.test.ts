import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DetectedCli } from "./detect.ts";
import {
	failureReason,
	findTool,
	planAutoUpdate,
	planUpdate,
	progressLine,
	runUpdate,
} from "./update.ts";

const found = (
	id: DetectedCli["id"],
	realPath: string,
	method: DetectedCli["method"],
	brew?: "cask" | "formula",
): DetectedCli => ({
	id,
	file: realPath,
	realPath,
	version: "1.0.0",
	method,
	...(brew ? { brew } : {}),
});
const find = ((name: string) => `/bin-tools/${name}`) as typeof findTool;
const plan = (detected: DetectedCli, finder = find) =>
	planUpdate(detected, {
		env: { PATH: "/x" },
		platform: "linux",
		find: finder,
	});

describe("planUpdate: the allow-list", () => {
	it("runs claude's own update for a native copy", () => {
		expect(
			plan(
				found("claude", "/h/.local/share/claude/versions/1/claude", "native"),
			),
		).toMatchObject({
			kind: "run",
			args: ["update"],
			display: "claude update",
		});
	});

	it("uses npm install -g with the public package for npm copies", () => {
		expect(plan(found("claude", "/n/lib/node_modules/x", "npm"))).toMatchObject(
			{
				kind: "run",
				file: "/bin-tools/npm",
				args: ["install", "-g", "@anthropic-ai/claude-code@latest"],
			},
		);
	});

	it("upgrades only known Homebrew names", () => {
		expect(
			plan(
				found(
					"claude",
					"/opt/homebrew/Caskroom/claude-code/2.1.3/claude",
					"homebrew",
					"cask",
				),
			),
		).toMatchObject({
			file: "/bin-tools/brew",
			args: ["upgrade", "--cask", "claude-code"],
		});
		const odd = plan(
			found(
				"claude",
				"/opt/homebrew/Caskroom/evil;rm/1/claude",
				"homebrew",
				"cask",
			),
		);
		expect(odd.kind).toBe("manual");
		expect(
			plan(
				found(
					"claude",
					"/opt/homebrew/Cellar/claude/1/claude",
					"homebrew",
					"formula",
				),
			).kind,
		).toBe("manual");
	});

	it("never updates a copy inside another app, and says which app", () => {
		const bundled = plan(
			found(
				"claude",
				"/Applications/Fake.app/Contents/Resources/bin/claude",
				"bundled",
			),
		);
		expect(bundled).toEqual({
			kind: "manual",
			reason: "This copy is part of Fake. Update it from that app.",
		});
	});

	it("leaves an unknown install to the person", () => {
		expect(plan(found("claude", "/odd/claude", "unknown"))).toMatchObject({
			kind: "manual",
			command: "claude update",
		});
	});

	it("says so when npm or brew is missing, with the command to run", () => {
		const none = (() => null) as typeof findTool;
		expect(
			plan(found("claude", "/n/lib/node_modules/x", "npm"), none),
		).toMatchObject({
			kind: "manual",
			command: "npm install -g @anthropic-ai/claude-code@latest",
		});
		expect(
			plan(
				found("claude", "/o/Caskroom/claude-code/1/claude", "homebrew", "cask"),
				none,
			),
		).toMatchObject({
			kind: "manual",
			command: "brew upgrade --cask claude-code",
		});
	});

	it("never plans sudo or a shell", () => {
		for (const detected of [
			found("claude", "/h/.local/share/claude/versions/1/claude", "native"),
			found("claude", "/n/lib/node_modules/x", "npm"),
			found("claude", "/o/Caskroom/claude-code/1/claude", "homebrew", "cask"),
		]) {
			const planned = plan(detected);
			expect(planned.kind).toBe("run");
			if (planned.kind !== "run") continue;
			expect(planned.display).not.toMatch(/sudo|sh -c|\|/);
			expect(planned.file).not.toMatch(/sudo|\/sh$/);
		}
	});
});

describe("planAutoUpdate", () => {
	const NPM = "/n/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe";
	const auto = (
		detected: DetectedCli,
		more: Partial<Parameters<typeof planAutoUpdate>[1]> = {},
	) =>
		planAutoUpdate(detected, {
			env: { PATH: "/x" },
			platform: "darwin",
			arch: "arm64",
			latest: "2.1.358",
			find,
			writable: () => true,
			...more,
		});

	it("npm: downloads first, then swaps in the copy's own folder, and can put the old one back", () => {
		const planned = auto(found("claude", NPM, "npm"));
		expect(planned?.before?.args).toEqual([
			"cache",
			"add",
			"@anthropic-ai/claude-code@2.1.358",
			"@anthropic-ai/claude-code-darwin-arm64@2.1.358",
		]);
		const install = (version: string) => [
			"install",
			"-g",
			"--prefix",
			"/n",
			"--prefer-offline",
			`@anthropic-ai/claude-code@${version}`,
		];
		expect(planned?.update.args).toEqual(install("2.1.358"));
		expect(planned?.restore?.args).toEqual(install("1.0.0"));
		expect(planned?.inPlace).toBe(true);
	});

	it("leaves an npm folder this user may not write, or a layout it does not know", () => {
		expect(
			auto(found("claude", NPM, "npm"), { writable: () => false }),
		).toBeNull();
		expect(
			auto(found("claude", "/n/node_modules/other/claude", "npm")),
		).toBeNull();
	});

	it("its own installer adds a version beside the old one, and the link can point back", () => {
		const real = "/h/.local/share/claude/versions/2.1.321";
		const link = {
			...found("claude", real, "native"),
			file: "/h/.local/bin/claude",
		};
		const planned = auto(link);
		expect(planned).toMatchObject({
			update: { file: "/h/.local/bin/claude", args: ["update"] },
			relink: { link: "/h/.local/bin/claude", target: real },
			inPlace: false,
		});
		// Whatever it clears away of npm's, it looks in an empty folder.
		for (const name of ["npm_config_prefix", "NPM_CONFIG_PREFIX"])
			expect(planned?.update.env?.[name]).toContain("no-npm-copies");
	});

	it("leaves Homebrew, a launcher of the person's own and the old ~/.claude/local kind alone", () => {
		expect(
			auto(
				found("claude", "/o/Caskroom/claude-code/1/claude", "homebrew", "cask"),
			),
		).toBeNull();
		expect(auto(found("claude", "/h/.local/bin/claude", "native"))).toBeNull();
		const old = found("claude", "/h/.claude/local/claude", "native");
		expect(auto(old)).toBeNull();
		// Its `claude update` removes a newer install's launcher: not behind the button either.
		expect(plan(old)).toMatchObject({ kind: "manual" });
	});

	it("runs nothing for a copy in another app, an unknown one, or a version that is not one", () => {
		expect(
			auto(found("claude", "/A/F.app/Contents/Resources/claude", "bundled")),
		).toBeNull();
		expect(auto(found("claude", "/odd/claude", "unknown"))).toBeNull();
		expect(
			auto(found("claude", NPM, "npm"), { latest: "latest; rm -rf" }),
		).toBeNull();
	});
});

describe("findTool", () => {
	it("looks beside the tool first for npm, then PATH", () => {
		const seen: string[] = [];
		findTool(
			"npm",
			{ beside: "/n/bin", env: { PATH: "/p1:/p2" }, platform: "linux" },
			(file) => {
				seen.push(file);
				return false;
			},
		);
		expect(seen.slice(0, 3)).toEqual(["/n/bin/npm", "/p1/npm", "/p2/npm"]);
		expect(
			findTool(
				"brew",
				{ beside: "/n/bin", env: { PATH: "/p1" }, platform: "linux" },
				(file) => file === "/opt/homebrew/bin/brew",
			),
		).toBe("/opt/homebrew/bin/brew");
	});
});

describe("progressLine and failureReason", () => {
	it("cleans colors and caps length", () => {
		expect(progressLine("\u001b[32mUpdating\u001b[0m  to 2.1.3 \u0007")).toBe(
			"Updating  to 2.1.3",
		);
		expect(progressLine("x".repeat(500))).toHaveLength(120);
	});

	it("names a permission failure and never offers sudo", () => {
		const reason = failureReason({
			code: 243,
			timedOut: false,
			output: ["npm ERR! code EACCES", "npm ERR! syscall mkdir"],
		});
		expect(reason).toEqual({
			reason: "Permission denied. ytimesy never uses sudo.",
			permission: true,
		});
	});

	it("reports the real last line, a timeout, or the exit code", () => {
		expect(
			failureReason({
				code: 1,
				timedOut: false,
				output: ["a", "network unreachable"],
			}).reason,
		).toBe("network unreachable");
		expect(
			failureReason({ code: null, timedOut: true, output: [] }).reason,
		).toMatch(/too long/);
		expect(failureReason({ code: 7, timedOut: false, output: [] }).reason).toBe(
			"The update stopped with code 7.",
		);
	});
});

describe("runUpdate", () => {
	const dirs: string[] = [];
	afterEach(() => {
		for (const dir of dirs.splice(0))
			fs.rmSync(dir, { recursive: true, force: true });
	});
	const fake = (body: string) => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cli-update-"));
		dirs.push(dir);
		const file = path.join(dir, "tool");
		fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
		return file;
	};
	const planFor = (file: string) =>
		({
			kind: "run",
			file,
			args: ["update"],
			display: "tool update",
			pathFirst: [],
		}) as const;

	it("streams short lines and succeeds on exit 0", async () => {
		const lines: string[] = [];
		const result = await runUpdate(
			planFor(fake('echo "Checking"\necho "Installed 2.0.0"')),
			{
				env: { PATH: "/usr/bin:/bin" },
				onLine: (line) => lines.push(line),
			},
		);
		expect(result).toEqual({ ok: true });
		expect(lines).toEqual(["Checking", "Installed 2.0.0"]);
	});

	it("one that outlives the app has no pipe to it and leads its own group", async () => {
		const calls: { stdio?: unknown; detached?: boolean }[] = [];
		const result = await runUpdate(planFor(fake("exit 0")), {
			env: { PATH: "/usr/bin:/bin" },
			onLine: () => undefined,
			outlivesApp: true,
			spawn: ((file: string, args: string[], options: object) => {
				calls.push(options);
				return spawn(file, args, options);
			}) as never,
		});
		expect(result).toEqual({ ok: true });
		expect(calls[0]).toMatchObject({ stdio: "ignore", detached: true });
	});

	it("reports permission denied from the tool's own output", async () => {
		const result = await runUpdate(
			planFor(
				fake(
					'echo "EACCES: permission denied, mkdir /usr/local/lib" >&2\nexit 243',
				),
			),
			{ env: { PATH: "/usr/bin:/bin" }, onLine: () => undefined },
		);
		expect(result).toMatchObject({ ok: false, permission: true });
	});

	it("stops a command that runs too long", async () => {
		const result = await runUpdate(planFor(fake("sleep 30")), {
			env: { PATH: "/usr/bin:/bin" },
			onLine: () => undefined,
			timeoutMs: 200,
		});
		expect(result).toMatchObject({ ok: false });
		expect(result.reason).toMatch(/too long/);
	});

	it("starts the command with no keys in its environment", async () => {
		const lines: string[] = [];
		await runUpdate(
			planFor(fake('echo "[$OPENAI_API_KEY][$ANTHROPIC_API_KEY]"')),
			{
				env: {
					PATH: "/usr/bin:/bin",
					OPENAI_API_KEY: "k",
					ANTHROPIC_API_KEY: "k2",
				},
				onLine: (line) => lines.push(line),
			},
		);
		expect(lines).toEqual(["[][]"]);
	});

	it("reports a missing file instead of throwing", async () => {
		const result = await runUpdate(planFor("/nonexistent/tool"), {
			env: { PATH: "/usr/bin:/bin" },
			onLine: () => undefined,
		});
		expect(result.ok).toBe(false);
	});
});
