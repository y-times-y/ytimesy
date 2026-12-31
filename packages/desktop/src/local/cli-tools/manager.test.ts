import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type {
	CliId,
	CliToolsState,
} from "../../../../../src/domain/cli-tools.ts";
import type { DetectedCli } from "./detect.ts";
import type { Latest, LatestVersions } from "./latest.ts";
import { createCliTools } from "./manager.ts";

const copy = (
	id: CliId,
	version: string | null,
	method: DetectedCli["method"] = "native",
	realPath = `/h/.${id}/bin/${id}`,
): DetectedCli => ({ id, file: realPath, realPath, version, method });

function setup(options: {
	installed?: Partial<Record<CliId, DetectedCli | null>>;
	latest?: LatestVersions;
	registry?: "ok" | "offline";
	confirm?: boolean;
	run?: (installed: Record<string, DetectedCli | null>) => {
		ok: boolean;
		reason?: string;
		permission?: boolean;
	};
	afterRun?: Partial<Record<CliId, DetectedCli | null>>;
	env?: NodeJS.ProcessEnv;
	route?: string;
	step?: (args: readonly string[], installed: Record<string, unknown>) => void;
}) {
	const installed: Record<string, DetectedCli | null> = {
		claude: null,
		...options.installed,
	};
	const latest: Latest = {
		known: () => options.latest ?? {},
		refresh: async () => ({
			versions: options.latest ?? {},
			registry: options.registry ?? "ok",
		}),
		settled: () => true,
	};
	const pushed: CliToolsState[] = [];
	const lines: string[] = [];
	const asked: unknown[] = [];
	const onUpdated = vi.fn();
	const run = vi.fn(
		async (
			plan: { args: readonly string[] },
			runInput: { onLine: (l: string) => void },
		) => {
			options.step?.(plan.args, installed);
			runInput.onLine("working");
			const outcome = options.run?.(installed) ?? { ok: true };
			if (options.afterRun) Object.assign(installed, options.afterRun);
			return outcome;
		},
	);
	const manager = createCliTools({
		env: options.env ?? { PATH: "/x" },
		platform: "linux",
		pause: async () => undefined,
		...(options.route ? { claudeRouteBinary: () => options.route } : {}),
		latest,
		detect: async (id) => installed[id] ?? null,
		run: run as never,
		confirm: async (question) => {
			asked.push(question);
			return options.confirm ?? true;
		},
		push: (state) => pushed.push(state),
		progress: (progress) => lines.push(progress.line),
		onUpdated,
	});
	return { manager, run, pushed, lines, asked, onUpdated, installed };
}

describe("status", () => {
	it("shows update available, and not installed", async () => {
		const { manager } = setup({
			installed: {
				claude: copy("claude", "2.1.300"),
			},
			latest: { claude: "2.1.337" },
		});
		const state = await manager.status();
		const by = Object.fromEntries(state.tools.map((tool) => [tool.id, tool]));
		expect(by.claude).toMatchObject({
			status: "update-available",
			canUpdate: true,
			command: "claude update",
			version: "2.1.300",
			latest: "2.1.337",
		});
		expect(state.tools).toHaveLength(1);
		expect((await setup({}).manager.status()).tools[0]).toMatchObject({
			status: "not-installed",
			installed: false,
		});
	});

	it("says unknown, not outdated, when the registry could not be read", async () => {
		const { manager } = setup({
			installed: { claude: copy("claude", "2.1.300") },
			latest: {},
			registry: "offline",
		});
		const state = await manager.status();
		expect(state.tools[0]).toMatchObject({ status: "unknown", latest: null });
		await vi.waitFor(async () => {
			expect((await manager.status()).registry).toBe("offline");
		});
	});

	it("cannot update a copy inside another app and says how", async () => {
		const { manager } = setup({
			installed: {
				claude: copy(
					"claude",
					"1.0.2",
					"bundled",
					"/Applications/Fake.app/Contents/Resources/bin/claude",
				),
			},
			latest: { claude: "2.1.337" },
		});
		const bundled = (await manager.status()).tools.find(
			(tool) => tool.id === "claude",
		);
		expect(bundled).toMatchObject({
			status: "update-available",
			canUpdate: false,
			manual: "This copy is part of Fake. Update it from that app.",
		});
	});

	it("pushes the newest versions when the registry answers after the first status", async () => {
		const { manager, pushed } = setup({
			installed: { claude: copy("claude", "2.1.300") },
			latest: { claude: "2.1.337" },
		});
		await manager.status();
		await vi.waitFor(() => expect(pushed.length).toBeGreaterThan(0));
		expect(pushed.at(-1)?.registry).toBe("ok");
	});
});

describe("update", () => {
	it("asks first, runs the allow-listed command, streams, re-detects and reports", async () => {
		const { manager, asked, lines, onUpdated, run } = setup({
			installed: { claude: copy("claude", "2.1.300") },
			latest: { claude: "2.1.337" },
			afterRun: { claude: copy("claude", "2.1.337") },
		});
		const result = await manager.update("claude");
		expect(asked).toEqual([
			{
				id: "claude",
				name: "Claude Code",
				from: "2.1.300",
				to: "2.1.337",
				command: "claude update",
			},
		]);
		expect(run).toHaveBeenCalledTimes(1);
		expect(lines).toEqual(["working"]);
		expect(result).toMatchObject({
			ok: true,
			version: "2.1.337",
			message: "Updated to 2.1.337.",
		});
		expect(onUpdated).toHaveBeenCalled();
		expect((await manager.status()).tools[0]).toMatchObject({
			status: "up-to-date",
		});
	});

	it("runs nothing when the person says no", async () => {
		const { manager, run } = setup({
			installed: { claude: copy("claude", "2.1.300") },
			confirm: false,
		});
		expect(await manager.update("claude")).toMatchObject({
			ok: false,
			cancelled: true,
		});
		expect(run).not.toHaveBeenCalled();
	});

	it("reports a permission failure with the command for a terminal", async () => {
		const { manager, onUpdated } = setup({
			installed: { claude: copy("claude", "2.1.300") },
			run: () => ({
				ok: false,
				reason: "Permission denied. ytimesy never uses sudo.",
				permission: true,
			}),
		});
		const result = await manager.update("claude");
		expect(result).toMatchObject({
			ok: false,
			version: "2.1.300",
			manualCommand: "claude update",
		});
		expect(result.message).toMatch(/Permission denied.*terminal/);
		expect(onUpdated).not.toHaveBeenCalled();
	});

	it("fails honestly when the command succeeded but the version did not move", async () => {
		const { manager } = setup({
			installed: { claude: copy("claude", "2.1.300") },
			latest: { claude: "2.1.337" },
		});
		const result = await manager.update("claude");
		expect(result.ok).toBe(false);
		expect(result.message).toMatch(/still 2\.1\.300/);
	});

	it("never runs a copy that is bundled in another app or has no plan", async () => {
		const { manager, run, asked } = setup({
			installed: {
				claude: copy(
					"claude",
					"1.0.2",
					"bundled",
					"/Applications/Fake.app/Contents/Resources/bin/claude",
				),
			},
		});
		const result = await manager.update("claude");
		expect(result).toMatchObject({ ok: false });
		expect(result.message).toMatch(/part of Fake/);
		expect(run).not.toHaveBeenCalled();
		expect(asked).toEqual([]);
	});

	it("takes only a tool name: anything else is refused", async () => {
		const { manager, run } = setup({
			installed: { claude: copy("claude", "2.1.300") },
		});
		for (const hostile of [
			"claude; rm -rf /",
			"codex",
			"grok",
			"../claude",
			{ id: "claude" },
			null,
			5,
		])
			expect(await manager.update(hostile)).toMatchObject({
				ok: false,
				message: "Unknown tool.",
			});
		expect(run).not.toHaveBeenCalled();
	});

	it("does not start a second update while one runs", async () => {
		let release = () => {};
		const { manager, run } = setup({
			installed: { claude: copy("claude", "2.1.300") },
		});
		run.mockImplementation(
			() =>
				new Promise((resolve) => {
					release = () => resolve({ ok: true });
				}),
		);
		const first = manager.update("claude");
		await vi.waitFor(() => expect(run).toHaveBeenCalled());
		expect(await manager.update("claude")).toMatchObject({
			ok: false,
			message: expect.stringMatching(/Another update/),
		});
		release();
		await first;
	});
});

describe("updateClaude: without a question", () => {
	const NPM = "/n/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe";
	const nativeCopy = (version: string): DetectedCli => ({
		id: "claude",
		file: "/h/.local/bin/claude",
		realPath: `/h/.local/share/claude/versions/${version}`,
		version,
		method: "native",
	});
	const native = {
		installed: { claude: nativeCopy("2.1.321") },
		latest: { claude: "2.1.358" },
		afterRun: { claude: nativeCopy("2.1.358") },
	};
	const yes = async () => true;
	const quiet = () => undefined;

	it("runs the same allow-listed command, asks nobody, and holds no start for Claude's own installer", async () => {
		const { manager, run, asked } = setup(native);
		const swapping = vi.fn();
		expect(await manager.updateClaude(yes, swapping)).toEqual({
			ok: true,
			version: "2.1.358",
		});
		expect(asked).toEqual([]);
		expect(run.mock.calls[0]?.[0]).toMatchObject({ args: ["update"] });
		expect(swapping).not.toHaveBeenCalled();
	});

	it("touches nothing when something opened meanwhile", async () => {
		const { manager, run } = setup(native);
		expect(await manager.updateClaude(async () => false, quiet)).toEqual({
			ok: false,
			waited: true,
		});
		expect(run).not.toHaveBeenCalled();
	});

	it("reports a version that did not move as not updated", async () => {
		const { manager } = setup({ ...native, afterRun: {} });
		expect(await manager.updateClaude(yes, quiet)).toEqual({ ok: false });
	});

	it("never updates a copy other than the one the chats run, nor counts one as the result", async () => {
		const other = setup({ ...native, route: "/h/other/claude" });
		expect(await other.manager.updateClaude(yes, quiet)).toEqual({ ok: false });
		expect(other.run).not.toHaveBeenCalled();
		// The update broke its copy; a newer one elsewhere is not it.
		const broken = setup({
			...native,
			afterRun: {
				claude: copy("claude", "2.1.358", "homebrew", "/opt/x/claude"),
			},
		});
		expect(await broken.manager.updateClaude(yes, quiet)).toEqual({
			ok: false,
			broken: true,
		});
	});

	it("leaves a copy it may not write alone", async () => {
		const { manager, run } = setup({
			installed: { claude: copy("claude", "2.1.321", "npm", NPM) },
			latest: { claude: "2.1.358" },
		});
		expect(await manager.updateClaude(yes, quiet)).toEqual({ ok: false });
		expect(run).not.toHaveBeenCalled();
	});

	it("npm: downloads before starts are held, and puts the old version back when the swap leaves none", async () => {
		const prefix = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-npm-"));
		try {
			const real = path.join(
				prefix,
				"lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe",
			);
			fs.mkdirSync(path.dirname(real), { recursive: true });
			fs.mkdirSync(path.join(prefix, "bin"));
			fs.writeFileSync(path.join(prefix, "bin", "npm"), "", { mode: 0o755 });
			const order: string[] = [];
			const old = copy("claude", "2.1.321", "npm", real);
			const { manager } = setup({
				env: { PATH: path.join(prefix, "bin") },
				installed: { claude: old },
				latest: { claude: "2.1.358" },
				step: (args, installed) => {
					order.push(`${args[0]} ${args.at(-1)?.split("@").at(-1)}`);
					if (args[0] === "install")
						installed.claude = args.at(-1)?.endsWith("@2.1.321") ? old : null;
				},
			});
			const outcome = await manager.updateClaude(
				async () => {
					order.push("guard");
					return true;
				},
				(on) => order.push(on ? "hold" : "release"),
			);
			expect(outcome).toEqual({ ok: false });
			expect(order).toEqual([
				"cache 2.1.358",
				"hold",
				"guard",
				"install 2.1.358",
				"install 2.1.321",
				"release",
			]);
			expect((await manager.status()).tools[0]?.version).toBe("2.1.321");
		} finally {
			fs.rmSync(prefix, { recursive: true, force: true });
		}
	});
});
