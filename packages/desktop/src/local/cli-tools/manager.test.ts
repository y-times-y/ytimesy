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
}) {
	const installed: Record<string, DetectedCli | null> = {
		claude: null,
		codex: null,
		grok: null,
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
		async (_plan: unknown, runInput: { onLine: (l: string) => void }) => {
			runInput.onLine("working");
			const outcome = options.run?.(installed) ?? { ok: true };
			if (options.afterRun) Object.assign(installed, options.afterRun);
			return outcome;
		},
	);
	const manager = createCliTools({
		env: { PATH: "/x" },
		platform: "linux",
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
	it("shows up to date, update available and not installed", async () => {
		const { manager } = setup({
			installed: {
				claude: copy("claude", "2.1.300"),
				codex: copy(
					"codex",
					"0.174.0",
					"npm",
					"/n/lib/node_modules/@openai/codex/bin/codex.js",
				),
			},
			latest: { claude: "2.1.337", codex: "0.174.0", grok: "1.0.104" },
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
		expect(by.codex?.status).toBe("up-to-date");
		expect(by.grok).toMatchObject({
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
				grok: copy(
					"grok",
					"1.0.2",
					"bundled",
					"/Applications/Fake.app/Contents/Resources/bin/grok",
				),
			},
			latest: { grok: "1.0.104" },
		});
		const grok = (await manager.status()).tools.find(
			(tool) => tool.id === "grok",
		);
		expect(grok).toMatchObject({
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
				grok: copy(
					"grok",
					"1.0.2",
					"bundled",
					"/Applications/Fake.app/Contents/Resources/bin/grok",
				),
			},
		});
		const result = await manager.update("grok");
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
