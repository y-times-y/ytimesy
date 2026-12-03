import { expect, it, vi } from "vitest";
import { claudeLaunch, runClaudeCodeOnComputer } from "./device-claude-code";

const NPM_SHIM = [
	"@ECHO off",
	"GOTO start",
	":find_dp0",
	"SET dp0=%~dp0",
	"EXIT /b",
	":start",
	"SETLOCAL",
	"CALL :find_dp0",
	'IF EXIST "%dp0%\\node.exe" (',
	'  SET "_prog=%dp0%\\node.exe"',
	") ELSE (",
	'  SET "_prog=node"',
	")",
	'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*',
].join("\r\n");

it("starts claude without a shell on Windows: an .exe directly, an npm .cmd shim through its own node and script", () => {
	const exists = (file: string) => file.endsWith("node.exe");
	expect(
		claudeLaunch("C:\\Users\\ada\\.local\\bin\\claude.exe", ["-p"], {
			platform: "win32",
		}),
	).toEqual({
		command: "C:\\Users\\ada\\.local\\bin\\claude.exe",
		args: ["-p"],
	});
	const launch = claudeLaunch("C:\\npm\\claude.cmd", ["-p", "--model", "m"], {
		platform: "win32",
		readFile: () => NPM_SHIM,
		exists,
	});
	expect(launch).toEqual({
		command: "C:\\npm\\node.exe",
		args: [
			"C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js",
			"-p",
			"--model",
			"m",
		],
	});
	// Without node.exe beside the shim, the user's node on PATH.
	expect(
		claudeLaunch("C:\\npm\\claude.cmd", [], {
			platform: "win32",
			readFile: () => NPM_SHIM,
			exists: () => false,
		}),
	).toMatchObject({ command: "node" });
});

it("refuses a Windows shim it cannot resolve instead of starting a shell", () => {
	const launch = claudeLaunch("C:\\npm\\claude.cmd", ["-p"], {
		platform: "win32",
		readFile: () => "@echo hello",
	});
	expect(launch).toHaveProperty("error");
	expect(
		claudeLaunch("C:\\npm\\claude.cmd", [], {
			platform: "win32",
			readFile: () => {
				throw new Error("gone");
			},
		}),
	).toHaveProperty("error");
});

it("starts claude as it is on macOS and Linux", () => {
	expect(
		claudeLaunch("/usr/local/bin/claude", ["-p"], { platform: "darwin" }),
	).toEqual({
		command: "/usr/local/bin/claude",
		args: ["-p"],
	});
});

it("refuses a model id that is not a plain model name, before anything starts", async () => {
	for (const model_id of [
		"sonnet & calc.exe",
		"opus; rm -rf ~",
		'a" --dangerously',
		"$(id)",
		"",
		"two words",
	]) {
		const finalize = vi.fn(async () => "failed" as const);
		const port = vi.fn();
		const outcome = await runClaudeCodeOnComputer(
			{
				turn: { model_id, id: "t", session_id: "s" },
				history: async () => ({ items: [], messages: [] }),
				port,
				finalize,
			} as never,
			{ allowed: () => true },
		);
		expect(outcome, model_id).toBe("failed");
		expect(finalize).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(finalize.mock.calls[0])).toContain("model");
		expect(port).not.toHaveBeenCalled();
	}
});
