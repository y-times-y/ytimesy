import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CliToolState } from "../../../../../src/domain/cli-tools.ts";
import {
	type AutoUpdateOutcome,
	claudeOpenHere,
	createAutoUpdate,
	TRY_AGAIN_AFTER_MS,
	updatesTurnedOff,
} from "./auto-update.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		fs.rmSync(dir, { recursive: true, force: true });
});
const folder = () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-auto-update-"));
	dirs.push(dir);
	return dir;
};

function setup(
	patch: Partial<CliToolState> = {},
	options: { file?: string } = {},
) {
	const tool: { value: CliToolState } = {
		value: {
			id: "claude",
			installed: true,
			version: "2.1.321",
			method: "native",
			latest: "2.1.358",
			status: "update-available",
			canUpdate: true,
			updatesItself: true,
			command: "claude update",
			...patch,
		},
	};
	const world = { busy: false, open: false, off: false, now: 1_000_000 };
	const file = options.file ?? path.join(folder(), "cli-auto-update.json");
	const update = vi.fn(
		async (
			guard: (repair: string) => Promise<boolean>,
		): Promise<AutoUpdateOutcome> => {
			if (!(await guard("repair it"))) return { ok: false, waited: true };
			tool.value = { ...tool.value, version: "2.1.358" };
			return { ok: true, version: "2.1.358" };
		},
	);
	const updated = vi.fn();
	const auto = createAutoUpdate({
		file,
		now: () => world.now,
		claude: async () => tool.value,
		busy: () => world.busy,
		openElsewhere: async () => world.open,
		turnedOff: () => world.off,
		update,
		updated,
	});
	return { auto, update, updated, world, tool, file };
}

describe("when Claude Code updates by itself", () => {
	it("updates one too old for a listed model, and says so once", async () => {
		const { auto, update, updated } = setup();
		expect(await auto.check()).toBe("updated");
		expect(updated).toHaveBeenCalledExactlyOnceWith("2.1.358");
		expect(auto.view()).toEqual({ on: true, updatedTo: "2.1.358" });
		expect(await auto.check()).toBe("current");
		expect(update).toHaveBeenCalledTimes(1);
	});

	it("leaves one that knows every listed model, even a few releases behind", async () => {
		const { auto, update } = setup({ version: "2.1.354" });
		expect(await auto.check()).toBe("current");
		expect(update).not.toHaveBeenCalled();
	});

	it("never runs beside a Claude turn or helper of ours, and spends no try on waiting", async () => {
		const { auto, update, world } = setup();
		world.busy = true;
		expect(await auto.check()).toBe("waiting");
		expect(update).not.toHaveBeenCalled();
		world.busy = false;
		expect(await auto.check()).toBe("updated");
	});

	it.each(["npm", "homebrew"] as const)(
		"%s replaces the file in place: waits for every open claude, also in a terminal",
		async (method) => {
			const { auto, update, world } = setup({ method });
			world.open = true;
			expect(await auto.check()).toBe("waiting");
			expect(update).not.toHaveBeenCalled();
			world.open = false;
			expect(await auto.check()).toBe("updated");
		},
	);

	it("its own installer keeps the running version: an open terminal does not hold it", async () => {
		const { auto, world } = setup({ method: "native" });
		world.open = true;
		expect(await auto.check()).toBe("updated");
	});

	it("looks once more right before the file is replaced", async () => {
		const { auto, update, world } = setup({ method: "npm" });
		update.mockImplementationOnce(async (guard) => {
			world.busy = true; // a turn began during the download
			return (await guard("repair it"))
				? { ok: true, version: "2.1.358" }
				: { ok: false, waited: true };
		});
		expect(await auto.check()).toBe("waiting");
		world.busy = false;
		expect(await auto.check()).toBe("updated");
	});

	it("tries a version at most once a day, also after a restart", async () => {
		const first = setup();
		first.update.mockResolvedValue({ ok: false });
		expect(await first.auto.check()).toBe("failed");
		expect(await first.auto.check()).toBe("tried");
		const again = setup({}, { file: first.file });
		expect(await again.auto.check()).toBe("tried");
		again.world.now += TRY_AGAIN_AFTER_MS + 1;
		expect(await again.auto.check()).toBe("updated");
		expect(first.updated).not.toHaveBeenCalled();
	});

	it.each([
		["a copy in another app", { method: "bundled", updatesItself: false }],
		[
			"an install it does not know",
			{ method: "unknown", updatesItself: false },
		],
	] as const)("never touches %s", async (_name, patch) => {
		const { auto, update } = setup(patch);
		expect(await auto.check()).toBe("manual");
		expect(update).not.toHaveBeenCalled();
	});

	it("does nothing without Claude Code, or when the newest version is not known", async () => {
		const gone = setup({ installed: false, version: null });
		expect(await gone.auto.check()).toBe("current");
		const offline = setup({ latest: null, status: "unknown" });
		expect(await offline.auto.check()).toBe("current");
		expect(offline.update).not.toHaveBeenCalled();
	});

	it("is on by default, and off is remembered", async () => {
		const { auto, update, file } = setup();
		expect(auto.view().on).toBe(true);
		auto.set(false);
		expect(await auto.check()).toBe("off");
		const next = setup({}, { file });
		expect(next.auto.view().on).toBe(false);
		expect(await next.auto.check()).toBe("off");
		expect(update).not.toHaveBeenCalled();
	});

	it("respects updates turned off in Claude Code itself", async () => {
		const { auto, world, update } = setup();
		world.off = true;
		expect(await auto.check()).toBe("off");
		expect(update).not.toHaveBeenCalled();
	});

	it("joins a check that is still running", async () => {
		const { auto, update } = setup();
		await Promise.all([auto.check(), auto.check()]);
		expect(update).toHaveBeenCalledTimes(1);
	});
});

describe("updatesTurnedOff", () => {
	it("reads Claude Code's own switches from the environment and its settings", () => {
		const home = folder();
		expect(updatesTurnedOff({}, home)).toBe(false);
		expect(updatesTurnedOff({ DISABLE_AUTOUPDATER: "1" }, home)).toBe(true);
		expect(updatesTurnedOff({ DISABLE_UPDATES: "true" }, home)).toBe(true);
		expect(updatesTurnedOff({ DISABLE_AUTOUPDATER: "0" }, home)).toBe(false);
		fs.mkdirSync(path.join(home, ".claude"));
		const file = path.join(home, ".claude", "settings.json");
		fs.writeFileSync(file, '{"env":{"DISABLE_AUTOUPDATER":"1"}}');
		expect(updatesTurnedOff({}, home)).toBe(true);
		fs.writeFileSync(file, "not json");
		expect(updatesTurnedOff({}, home)).toBe(false);
	});
});

describe("claudeOpenHere", () => {
	const listing = (stdout: string, code: number | null = 0) =>
		claudeOpenHere({ list: async () => ({ code, stdout }) });
	it("sees a claude by its program name only", async () => {
		expect(await listing("/bin/zsh\n/opt/homebrew/bin/claude\n")).toBe(true);
		expect(await listing("claude\n")).toBe(true);
		expect(await listing("/x/claude-code/bin/claude.exe\n")).toBe(true);
		expect(
			await listing(
				"/Applications/Claude.app/Contents/MacOS/Claude\n/bin/zsh\n/usr/bin/claudette\n",
			),
		).toBe(false);
	});
	it("takes a list it cannot read for an open one", async () => {
		expect(await listing("", 1)).toBe(true);
	});
});
