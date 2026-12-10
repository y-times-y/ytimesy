import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { localAgentEnv } from "./local-agent-env";

const app = {
	PATH: "/usr/bin:/bin",
	HOME: "/Users/ada",
	LANG: "en_US.UTF-8",
	TERM: "xterm-256color",
	SHELL: "/bin/zsh",
	USER: "ada",
	TMPDIR: "/var/tmp",
	GIT_AUTHOR_NAME: "Ada",
	GIT_AUTHOR_EMAIL: "ada@example.com",
	GIT_CONFIG_GLOBAL: "/Users/ada/.gitconfig",
	https_proxy: "http://proxy:3128",
	NO_PROXY: "localhost",
	SSH_AUTH_SOCK: "/tmp/agent.sock",
	NVM_DIR: "/Users/ada/.nvm",
	LC_ALL: "C",
	XDG_CONFIG_HOME: "/Users/ada/.config",
	YTIMESY_FORCE_TMUX_SHIM: "1",
};
const secrets = {
	XAI_API_KEY: "xai-secret",
	OPENAI_API_KEY: "sk-secret",
	ANTHROPIC_API_KEY: "sk-ant-secret",
	AWS_SECRET_ACCESS_KEY: "aws-secret",
	GITHUB_TOKEN: "ghp_secret",
	YTIMESY_DEV_SESSION_COOKIE: "cookie",
	YTIMESY_TEST_SESSION_TOKEN: "token",
	ELECTRON_RUN_AS_NODE: "1",
	NODE_OPTIONS: "--require /evil.js",
};

it("keeps what ordinary tools need and drops everything else", () => {
	const env = localAgentEnv({ ...app, ...secrets });
	expect(env).toEqual(app);
});

it("keeps Windows' own variables, whatever their case", () => {
	const env = localAgentEnv(
		{
			Path: "C:\\Windows",
			SystemRoot: "C:\\Windows",
			USERPROFILE: "C:\\Users\\ada",
			APPDATA: "C:\\Users\\ada\\AppData\\Roaming",
			COMSPEC: "C:\\Windows\\system32\\cmd.exe",
			XAI_API_KEY: "x",
		},
		"win32",
	);
	expect(Object.keys(env).sort()).toEqual([
		"APPDATA",
		"COMSPEC",
		"Path",
		"SystemRoot",
		"USERPROFILE",
	]);
});

it("refuses cloud-only capabilities (npm-installed language, debugger and browser tools) cleanly on this computer", async () => {
	const { localWorkspaceMachines } = await import("./local-workspace-machines");
	const machines = localWorkspaceMachines({ shell: null });
	const output = await machines.runCapability?.(
		"x" as never,
		{ capability: "language", source: "", arguments: {} },
		new AbortController().signal,
	);
	expect(output?.exitCode).toBe(1);
	expect(output?.stderr).toContain("cloud machine");
	expect(output?.stderr).toContain("read_file");
});

it("runs npm, git, node and python in the reduced environment", () => {
	const env = localAgentEnv({ ...process.env, XAI_API_KEY: "xai-secret" });
	const run = (command: string, ...args: string[]) =>
		execFileSync(command, args, { env, encoding: "utf8" }).trim();
	expect(run("git", "--version")).toMatch(/^git version/);
	expect(run("node", "-p", "process.env.XAI_API_KEY ?? 'none'")).toBe("none");
	expect(run("node", "-p", "1+1")).toBe("2");
	expect(run("npm", "--version")).toMatch(/^\d+\./);
	expect(run("python3", "-c", "print(40+2)")).toBe("42");
});
