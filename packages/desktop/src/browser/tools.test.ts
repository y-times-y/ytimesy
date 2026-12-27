import { type SpawnOptions, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { browserToolsPath, startPageTools as start } from "./tools.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		fs.rmSync(dir, { recursive: true, force: true });
});

/** The stand-in helper is a script, which Windows does not start by its first line. */
const startPageTools: typeof start = (input) =>
	start({
		...input,
		...(input.binary.startsWith(os.tmpdir())
			? {
					spawnProcess: ((
						file: string,
						args: string[],
						options: SpawnOptions,
					) =>
						spawn(process.execPath, [file, ...args], options)) as typeof spawn,
				}
			: {}),
	});

/** A stand-in helper: a node script that speaks the helper's MCP lines. */
function fakeHelper(body: string) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ybt-test-"));
	dirs.push(dir);
	const file = path.join(dir, "ytimesy-browser-tools");
	fs.writeFileSync(
		file,
		`#!${process.execPath}
const readline = require("node:readline");
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  if (m.method === "initialize") return send({ jsonrpc: "2.0", id: m.id, result: {} });
  ${body}
});
`,
		{ mode: 0o755 },
	);
	return file;
}

function bridge() {
	const state = { closed: 0 };
	return {
		state,
		value: {
			wsUrl: "ws://127.0.0.1:1/token/devtools/browser/x",
			close: async () => {
				state.closed++;
			},
		},
	};
}

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

describe("the page tools of a turn", () => {
	it("starts the helper with only the bridge address and a private folder", async () => {
		const file = fakeHelper(
			`send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify({ env: Object.keys(process.env).sort(), ws: process.env.BU_CDP_WS, home: process.env.BH_HOME, pid: process.pid }) }] } });`,
		);
		const b = bridge();
		const tools = await startPageTools({ binary: file, bridge: b.value });
		const answer = await tools.call("browser_page_info", {});
		const info = JSON.parse(answer.text) as {
			env: string[];
			ws: string;
			home: string;
			pid: number;
		};
		// Windows gives every process a few of its own (SYSTEMROOT, TEMP…).
		const systems =
			process.platform === "win32"
				? /^(HOMEDRIVE|HOMEPATH|LOGONSERVER|PATH|SYSTEMDRIVE|SYSTEMROOT|TEMP|USERDOMAIN|USERNAME|USERPROFILE|WINDIR)$/i
				: /^__CF/;
		expect(info.env.filter((name) => !systems.test(name))).toEqual([
			"BH_HOME",
			"BU_CDP_WS",
		]);
		expect(info.ws).toBe(b.value.wsUrl);
		expect(fs.statSync(info.home).isDirectory()).toBe(true);
		await tools.close();
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(alive(info.pid)).toBe(false);
		expect(fs.existsSync(info.home)).toBe(false);
		expect(b.state.closed).toBe(1);
		await tools.close();
		expect(b.state.closed).toBe(1);
	});

	it("gives two sessions two private folders", async () => {
		const file = fakeHelper(
			`send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: process.env.BH_HOME }] } });`,
		);
		const a = await startPageTools({ binary: file, bridge: bridge().value });
		const c = await startPageTools({ binary: file, bridge: bridge().value });
		const [one, two] = await Promise.all([a.call("x", {}), c.call("x", {})]);
		expect(one.text).not.toBe(two.text);
		await a.close();
		await c.close();
	});

	it("returns text and images of an answer", async () => {
		const file = fakeHelper(
			`send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "{}" }, { type: "image", data: "AAAA", mimeType: "image/png" }] } });`,
		);
		const tools = await startPageTools({
			binary: file,
			bridge: bridge().value,
		});
		expect(await tools.call("browser_screenshot", {})).toEqual({
			text: "{}",
			images: [{ data: "AAAA", mimeType: "image/png" }],
		});
		await tools.close();
	});

	it("turns a helper error into an Error with the helper's words", async () => {
		const file = fakeHelper(
			`send({ jsonrpc: "2.0", id: m.id, result: { isError: true, content: [{ type: "text", text: "Typing into a password field is not allowed." }] } });`,
		);
		const tools = await startPageTools({
			binary: file,
			bridge: bridge().value,
		});
		await expect(tools.call("browser_type", { text: "x" })).rejects.toThrow(
			"password",
		);
		await tools.close();
	});

	it("a missing helper is a plain error and shuts the bridge", async () => {
		const b = bridge();
		await expect(
			startPageTools({
				binary: "/nonexistent/ytimesy-browser-tools",
				bridge: b.value,
			}),
		).rejects.toThrow("not part of this build");
		expect(b.state.closed).toBe(1);
	});

	it("a helper that dies mid-call fails that call, and later ones, without crashing", async () => {
		const file = fakeHelper(`process.exit(3);`);
		const tools = await startPageTools({
			binary: file,
			bridge: bridge().value,
		});
		await expect(tools.call("browser_page_info", {})).rejects.toThrow(
			/helper stopped/,
		);
		await expect(tools.call("browser_page_info", {})).rejects.toThrow(
			/stopped/,
		);
		await tools.close();
	});

	it("an aborted call ends with the cancel, and close then ends the helper", async () => {
		const file = fakeHelper(`/* never answers */`);
		const b = bridge();
		const tools = await startPageTools({ binary: file, bridge: b.value });
		const controller = new AbortController();
		const call = tools.call("browser_wait", {}, controller.signal);
		setTimeout(() => controller.abort(), 20);
		await expect(call).rejects.toThrow(/cancelled/);
		await tools.close();
		expect(b.state.closed).toBe(1);
	});
});

describe("where the helper is", () => {
	const at = (
		platform: NodeJS.Platform,
		packaged: boolean,
		exists: (target: string) => boolean = () => true,
	) =>
		browserToolsPath({
			platform,
			arch: "arm64",
			resourcesPath: "/app/resources",
			packaged,
			sourceDir: "/src/desktop",
			exists,
		})?.replaceAll("\\", "/");

	it("is in the installed app's resources on every system", () => {
		expect(at("darwin", true)).toBe(
			"/app/resources/browser-tools/ytimesy-browser-tools",
		);
		expect(at("linux", true)).toBe(
			"/app/resources/browser-tools/ytimesy-browser-tools",
		);
		expect(at("win32", true)).toBe(
			"/app/resources/browser-tools/ytimesy-browser-tools.exe",
		);
	});

	it("is in the build folder from the sources: one for both CPUs on a Mac, this CPU's elsewhere", () => {
		expect(at("darwin", false)).toBe(
			"/src/desktop/browser-tools/build/ytimesy-browser-tools",
		);
		expect(at("linux", false)).toBe(
			"/src/desktop/browser-tools/build/arm64/ytimesy-browser-tools",
		);
		expect(at("win32", false)).toBe(
			"/src/desktop/browser-tools/build/arm64/ytimesy-browser-tools.exe",
		);
	});

	it("is null in a build without it", () => {
		expect(at("linux", true, () => false)).toBeUndefined();
	});
});
