import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boxCallRunsOnEdge } from "#/domain/claude-box-tools";
import {
	agentSecretsEnvFile,
	REDACTED,
	secretForms,
} from "#/domain/project-secret";
import { commandRoot } from "../services/api-agent-command-tools";
import { commandScopeRoot } from "../services/api-command-scope";
import type { GuestExec } from "./identity-machines";
import {
	type ClaudeBoxToolsConfig,
	type ClaudeBoxToolsServer,
	startClaudeBoxTools,
} from "./server";

// This run's own: the tools' commands really run here, and a turn's scope lives
// in /tmp. With a fixed id, another test file ending "the same" turn stopped
// these commands before they ran (no output, exit 130).
const SESSION = randomUUID();
const TURN = randomUUID();
const EDGE = "https://edge.example/claude/mcp";
const SECRET = "sk-live-0123456789abcdef";

/** The chat's VM, played by this machine's shell: the tools' real commands run here. */
const localExec: GuestExec = (options) =>
	new Promise((resolve) => {
		const child = execFile(
			"bash",
			["-c", options.command],
			{ timeout: options.timeoutMs, maxBuffer: 64 * 1024 * 1024 },
			(error, stdout, stderr) =>
				resolve({
					stdout,
					stderr,
					statusCode:
						error && typeof error.code === "number"
							? error.code
							: error
								? null
								: 0,
				}),
		);
		child.stdin?.end(
			options.stdin === undefined
				? undefined
				: Buffer.from(options.stdin, "base64"),
		);
	});

/** The edge's MCP route: lists ytimesy's tools and answers forwarded calls. */
function fakeEdge() {
	const calls: { method: string; params: unknown; authorization: string }[] =
		[];
	const fetcher = vi.fn(
		async (url: string | URL | Request, init?: RequestInit) => {
			expect(String(url)).toBe(EDGE);
			const body = JSON.parse(String(init?.body));
			calls.push({
				method: body.method,
				params: body.params,
				authorization: new Headers(init?.headers).get("authorization") ?? "",
			});
			const result =
				body.method === "tools/list"
					? {
							tools: ["bash", "read", "write", "edit", "canvas"].map(
								(name) => ({
									name,
									description: name,
									inputSchema: { type: "object" },
								}),
							),
						}
					: {
							content: [{ type: "text", text: `edge ran ${body.params.name}` }],
							isError: false,
						};
			return Response.json({ jsonrpc: "2.0", id: body.id, result });
		},
	);
	return { calls, fetcher: fetcher as unknown as typeof fetch };
}

const started: ClaudeBoxToolsServer[] = [];
const directories: string[] = [];
afterEach(async () => {
	for (const server of started.splice(0)) await server.close();
	for (const directory of directories.splice(0))
		rmSync(directory, { recursive: true, force: true });
	for (const directory of [commandScopeRoot(TURN), commandRoot(SESSION)])
		rmSync(directory, { recursive: true, force: true });
});

async function start(
	overrides: Partial<ClaudeBoxToolsConfig> = {},
	exec: GuestExec = localExec,
	envPath?: string,
) {
	const cwd = mkdtempSync(join(tmpdir(), "box-tools-repo-"));
	directories.push(cwd);
	const edge = fakeEdge();
	const server = await startClaudeBoxTools({
		config: {
			token: "fs-identity-token",
			vmId: "vm-1",
			linuxUser: "ubuntu",
			cwd,
			sessionId: SESSION,
			turnId: TURN,
			shape: "core",
			tools: ["bash", "read", "write", "edit"],
			redact: ["ghs_turn_git_token"],
			...overrides,
		},
		edge: { url: EDGE, headers: { Authorization: "Bearer edge-grant" } },
		exec,
		fetch: edge.fetcher,
		...(envPath ? { envPath } : {}),
	});
	started.push(server);
	const rpc = async (
		method: string,
		params: unknown = {},
		headers = server.headers,
	) => {
		const response = await fetch(server.url, {
			method: "POST",
			headers: { ...headers, "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }),
		});
		return {
			status: response.status,
			body:
				response.status === 200
					? ((await response.json()) as { result: unknown })
					: null,
		};
	};
	const call = async (name: string, args: Record<string, unknown>) =>
		(await rpc("tools/call", { name, arguments: args })).body?.result as {
			content: { type: string; text: string }[];
			isError: boolean;
		};
	return { cwd, edge, server, rpc, call };
}

describe("the runner box's tool server", () => {
	it("runs the lean file tools itself against the VM, and lists the edge's tools", async () => {
		const box = await start();
		expect([...box.server.local].sort()).toEqual([
			"bash",
			"edit",
			"read",
			"write",
		]);
		const listed = await box.rpc("tools/list");
		if (!listed.body)
			throw new Error("The tools/list response was not successful.");
		expect(
			(listed.body.result as { tools: { name: string }[] }).tools.map(
				(tool) => tool.name,
			),
		).toEqual(["bash", "read", "write", "edit", "canvas"]);
		const written = await box.call("write", {
			path: "notes.txt",
			content: "hello box\n",
		});
		expect(written.isError).toBe(false);
		expect(readFileSync(join(box.cwd, "notes.txt"), "utf8")).toBe(
			"hello box\n",
		);
		const read = await box.call("read", { path: "notes.txt" });
		expect(read.content[0]?.text).toContain("hello box");
		const edited = await box.call("edit", {
			path: "notes.txt",
			edits: [{ old_string: "hello", new_string: "goodbye" }],
		});
		expect(edited.isError).toBe(false);
		expect(readFileSync(join(box.cwd, "notes.txt"), "utf8")).toBe(
			"goodbye box\n",
		);
		// A foreground command through the runtime's tracked command runner.
		const ran = await box.call("bash", { command: "cat notes.txt && pwd" });
		expect(ran.isError).toBe(false);
		expect(ran.content[0]?.text).toContain("goodbye box");
		expect(ran.content[0]?.text).toContain(box.cwd);
		// Only the list went to the edge: no workspace call woke the chat's object.
		expect(box.edge.calls.map((call) => call.method)).toEqual(["tools/list"]);
		expect(box.edge.calls[0]?.authorization).toBe("Bearer edge-grant");
	});

	it("sends the tools it does not serve, background starts and ytimesy-browser to the edge", async () => {
		const box = await start();
		expect((await box.call("canvas", { title: "x" })).content[0]?.text).toBe(
			"edge ran canvas",
		);
		expect(
			(await box.call("bash", { command: "npm run dev", background: true }))
				.content[0]?.text,
		).toBe("edge ran bash");
		expect(
			(await box.call("bash", { command: "ytimesy-browser screenshot" }))
				.content[0]?.text,
		).toBe("edge ran bash");
		expect(
			box.edge.calls
				.filter((call) => call.method === "tools/call")
				.map((call) => call.params),
		).toEqual([
			{ name: "canvas", arguments: { title: "x" } },
			{ name: "bash", arguments: { command: "npm run dev", background: true } },
			{ name: "bash", arguments: { command: "ytimesy-browser screenshot" } },
		]);
	});

	it("uses native IDs for local write deduplication without collapsing a distinct identical invocation", async () => {
		const box = await start();
		const invoke = (id: string, content = "requested\n") =>
			box.rpc("tools/call", {
				name: "write",
				arguments: { path: "identity.txt", content },
				_meta: { "claudecode/toolUseId": id },
			});
		await invoke("toolu_write_alpha");
		writeFileSync(join(box.cwd, "identity.txt"), "changed elsewhere\n");
		await invoke("toolu_write_alpha");
		expect(readFileSync(join(box.cwd, "identity.txt"), "utf8")).toBe(
			"changed elsewhere\n",
		);
		const mismatch = await invoke("toolu_write_alpha", "different arguments\n");
		expect(mismatch.body?.result).toMatchObject({ isError: true });
		expect(readFileSync(join(box.cwd, "identity.txt"), "utf8")).toBe(
			"changed elsewhere\n",
		);
		await invoke("toolu_write_beta");
		expect(readFileSync(join(box.cwd, "identity.txt"), "utf8")).toBe(
			"requested\n",
		);
	});

	it("does not replay a failed local write under the same native ID after partial effects", async () => {
		let cwd = "";
		let attemptedWrites = 0;
		const fault: GuestExec = async (options) => {
			if (
				options.stdin &&
				Buffer.from(options.stdin, "base64")
					.toString()
					.includes('"content":"uncertain_payload_z9"')
			) {
				attemptedWrites++;
				writeFileSync(join(cwd, "uncertain.txt"), "partial effect\n");
				throw Object.assign(new Error("socket hang up after write"), {
					status: 502,
				});
			}
			return localExec(options);
		};
		const box = await start({}, fault);
		cwd = box.cwd;
		const request = {
			name: "write",
			arguments: { path: "uncertain.txt", content: "uncertain_payload_z9" },
			_meta: { "claudecode/toolUseId": "toolu_uncertain_z9" },
		};
		expect((await box.rpc("tools/call", request)).body?.result).toMatchObject({
			isError: true,
		});
		expect(attemptedWrites).toBe(1);
		expect((await box.rpc("tools/call", request)).body?.result).toMatchObject({
			isError: true,
		});
		expect(attemptedWrites).toBe(1);
		expect(readFileSync(join(cwd, "uncertain.txt"), "utf8")).toBe(
			"partial effect\n",
		);
		expect(box.edge.calls.some((call) => call.method === "tools/call")).toBe(
			false,
		);
	});

	it("preserves native invocation metadata when forwarding a tool", async () => {
		const box = await start();
		await box.rpc("tools/call", {
			name: "canvas",
			arguments: { title: "evidence" },
			_meta: { "claudecode/toolUseId": "toolu_forward_z9" },
		});
		expect(
			box.edge.calls.find((call) => call.method === "tools/call")?.params,
		).toEqual({
			name: "canvas",
			arguments: { title: "evidence" },
			_meta: { "claudecode/toolUseId": "toolu_forward_z9" },
		});
	});

	it("hands a call to the edge when the provider refused it before anything ran", async () => {
		const refusing: GuestExec = async () => {
			throw Object.assign(new Error("vm paused"), { status: 409 });
		};
		const box = await start({}, refusing);
		expect((await box.call("read", { path: "a.txt" })).content[0]?.text).toBe(
			"edge ran read",
		);
	});

	it("reports an unknown outcome instead of running a call twice", async () => {
		const failing: GuestExec = async () => {
			throw Object.assign(new Error("socket hang up"), { status: 502 });
		};
		const box = await start({}, failing);
		const result = await box.call("read", { path: "a.txt" });
		expect(result.isError).toBe(true);
		expect(
			box.edge.calls.filter((call) => call.method === "tools/call"),
		).toEqual([]);
	});

	it("removes the turn's VM tokens from what it returns", async () => {
		const box = await start();
		writeFileSync(join(box.cwd, "creds"), "token=ghs_turn_git_token\n");
		const read = await box.call("read", { path: "creds" });
		expect(JSON.stringify(read)).not.toContain("ghs_turn_git_token");
	});

	it("redacts the project's runtime secrets on the VM, so their values never reach the box", async () => {
		const secrets = mkdtempSync(join(tmpdir(), "box-tools-secrets-"));
		directories.push(secrets);
		const envPath = join(secrets, "agent.env");
		writeFileSync(
			envPath,
			agentSecretsEnvFile([
				{ name: "API_KEY", value: SECRET, kind: "runtime" },
			]),
		);
		const seen: string[] = [];
		const watching: GuestExec = async (options) => {
			const result = await localExec(options);
			seen.push(`${result.stdout}${result.stderr}`);
			return result;
		};
		const box = await start({ redactOnVm: true }, watching, envPath);
		writeFileSync(join(box.cwd, ".env"), `API_KEY=${SECRET}\nOTHER=1\n`);
		const read = await box.call("read", { path: ".env" });
		expect(read.content[0]?.text).toContain(`API_KEY=${REDACTED}`);
		const ran = await box.call("bash", {
			command: `. ${envPath}; echo "$API_KEY"; printf %s "$API_KEY" | base64`,
		});
		expect(ran.content[0]?.text).toContain(REDACTED);
		expect(JSON.stringify([read, ran])).not.toContain(SECRET);
		// Nothing the VM sent the box held the value, in any form the edge redacts.
		for (const output of seen)
			for (const form of secretForms(SECRET))
				expect(output).not.toContain(form);
		expect(
			box.edge.calls.filter((call) => call.method === "tools/call"),
		).toEqual([]);
	});

	it("hands an edit of a file holding a secret to the edge, without writing the placeholder over it", async () => {
		const secrets = mkdtempSync(join(tmpdir(), "box-tools-secrets-"));
		directories.push(secrets);
		const envPath = join(secrets, "agent.env");
		writeFileSync(
			envPath,
			agentSecretsEnvFile([
				{ name: "API_KEY", value: SECRET, kind: "runtime" },
			]),
		);
		const box = await start({ redactOnVm: true }, localExec, envPath);
		writeFileSync(join(box.cwd, ".env"), `API_KEY=${SECRET}\nOTHER=1\n`);
		const args = {
			path: ".env",
			edits: [{ old_string: "OTHER=1", new_string: "OTHER=2" }],
		};
		expect((await box.call("edit", args)).content[0]?.text).toBe(
			"edge ran edit",
		);
		expect(readFileSync(join(box.cwd, ".env"), "utf8")).toBe(
			`API_KEY=${SECRET}\nOTHER=1\n`,
		);
		expect(
			box.edge.calls
				.filter((call) => call.method === "tools/call")
				.map((call) => call.params),
		).toEqual([{ name: "edit", arguments: args }]);
		// A file without a secret is still edited on the box.
		writeFileSync(join(box.cwd, "plain.txt"), "OTHER=1\n");
		const edited = await box.call("edit", { ...args, path: "plain.txt" });
		expect(edited.isError).toBe(false);
		expect(readFileSync(join(box.cwd, "plain.txt"), "utf8")).toBe("OTHER=2\n");
	});

	it("shows no part of a value where long output is cut", async () => {
		const secrets = mkdtempSync(join(tmpdir(), "box-tools-secrets-"));
		directories.push(secrets);
		const envPath = join(secrets, "agent.env");
		writeFileSync(
			envPath,
			agentSecretsEnvFile([
				{ name: "API_KEY", value: SECRET, kind: "runtime" },
			]),
		);
		const token = "ghs_turn_git_token";
		const box = await start({ redactOnVm: true }, localExec, envPath);
		// The project's value only the VM knows; the turn's token only the box.
		for (const [from, value] of [
			["os.environ['API_KEY']", SECRET],
			["'ghs_turn'+'_git_token'", token],
		] as const)
			for (const at of [1, 5, 12, value.length - 1]) {
				const ran = await box.call("bash", {
					command: `. ${envPath}; python3 -c "import os; print('x'*60000 + ${from} + 'y'*${50 * 1024 - at}, end='')"`,
				});
				const shown = ran.content[0]?.text ?? "";
				expect(shown).toContain("yyyy");
				for (let part = 0; part + 4 <= value.length; part++)
					expect(shown.slice(0, 200)).not.toContain(
						value.slice(part, part + 4),
					);
			}
	}, 30_000);

	it("no output means nothing ran or nothing was printed, never output that was not redacted", async () => {
		const secrets = mkdtempSync(join(tmpdir(), "box-tools-secrets-"));
		directories.push(secrets);
		const envPath = join(secrets, "agent.env");
		writeFileSync(
			envPath,
			agentSecretsEnvFile([
				{ name: "API_KEY", value: SECRET, kind: "runtime" },
			]),
		);
		const box = await start({ redactOnVm: true }, localExec, envPath);
		const command = `. ${envPath}; echo "$API_KEY" | tee ran.txt`;
		// The turn was stopped: its commands do not run, and say so.
		const scope = commandScopeRoot(TURN);
		mkdirSync(scope, { recursive: true });
		writeFileSync(join(scope, "stopped"), "");
		const stopped = await box.call("bash", { command });
		expect(stopped.content[0]?.text).toBe(
			"(no output)\n\nCommand exited with code 130",
		);
		expect(() => readFileSync(join(box.cwd, "ran.txt"))).toThrow();
		rmSync(scope, { recursive: true });
		// A command that fails keeps its output, redacted.
		const failed = await box.call("bash", { command: `${command}; exit 7` });
		expect(failed.content[0]?.text).toBe(
			`${REDACTED}\n\n\nCommand exited with code 7`,
		);
	});

	it("shows no output when the VM cannot redact it", async () => {
		const box = await start(
			{ redactOnVm: true },
			localExec,
			"/nonexistent/agent.env",
		);
		writeFileSync(join(box.cwd, "a.txt"), "visible\n");
		const read = await box.call("read", { path: "a.txt" });
		expect(read.isError).toBe(true);
		expect(JSON.stringify(read)).not.toContain("visible");
	});

	it("answers only Claude Code, which holds its random bearer", async () => {
		const box = await start();
		expect((await box.rpc("tools/list", {}, {})).status).toBe(401);
		expect(
			(
				await box.rpc(
					"tools/list",
					{},
					{ Authorization: "Bearer fs-identity-token" },
				)
			).status,
		).toBe(401);
		expect(box.server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
	});
});

describe("which box tool calls go to the edge", () => {
	it("is background starts in every lean shape and ytimesy-browser or ytimesy-job commands", () => {
		expect(boxCallRunsOnEdge({ command: "ls", run_in_background: true })).toBe(
			true,
		);
		expect(boxCallRunsOnEdge({ cmd: "ls", background: true })).toBe(true);
		expect(boxCallRunsOnEdge({ command: "ls", is_background: true })).toBe(
			true,
		);
		expect(boxCallRunsOnEdge({ command: "ytimesy-job wait 1" })).toBe(true);
		expect(boxCallRunsOnEdge({ command: "ls -la", background: false })).toBe(
			false,
		);
		expect(boxCallRunsOnEdge({ path: "src/a.ts" })).toBe(false);
		expect(boxCallRunsOnEdge(null)).toBe(false);
	});
});
