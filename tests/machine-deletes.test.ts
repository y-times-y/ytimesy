import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { Freestyle } from "freestyle";
import { describe, expect, it, vi } from "vitest";
import {
	deleteUnusedSnapshot,
	deleteUnusedVm,
	MachineStillInUse,
} from "../src/server/adapters/freestyle/delete-vm";

// Production 2026-12-24: a project's cloud chats could not start because the
// machine its environment was built on was gone. What a cleanup may delete is
// decided in one place (delete-vm.ts); a new delete anywhere else fails here.

const DELETE = /\.ref\([^)]*\)\s*\.delete\(\)|\bvm\.delete\(\)/g;
/** Deletes that are not a cleanup, with how many each file has and why. */
const ALLOWED: Readonly<Record<string, number>> = {
	// The rule itself.
	"src/server/adapters/freestyle/delete-vm.ts": 1,
	// The person's own delete, test machines, and copies this very call made and could not use.
	"src/server/adapters/freestyle/workspace-machines.ts": 6,
	// A chat's own machine, after its recovery copy was verified and saved.
	"src/server/adapters/freestyle/workspace-retention.ts": 1,
};

/** The same for images: copies a call made itself and is done with. */
const IMAGES_ALLOWED: Readonly<Record<string, number>> = {
	// The rule itself.
	"src/server/adapters/freestyle/delete-vm.ts": 1,
	// A chat's or an account's own removal, and copies this very call made.
	"src/server/adapters/freestyle/workspace-machines.ts": 3,
	// A chat's own recovery copies, which only its retention row names.
	"src/server/adapters/freestyle/workspace-retention.ts": 5,
	// An image this very call made and could not use.
	"src/server/adapters/freestyle/workspace-runtime.ts": 1,
};

describe("deleting machines", () => {
	it("happens only in the places listed here", () => {
		const files = execFileSync(
			"git",
			["ls-files", "src/server", "--cached", "--others", "--exclude-standard"],
			{ encoding: "utf8" },
		)
			.split("\n")
			.filter((file) => /\.ts$/.test(file) && !/\.test\.ts$/.test(file));
		const found = Object.fromEntries(
			files.flatMap((file) => {
				const count = readFileSync(file, "utf8").match(DELETE)?.length ?? 0;
				return count ? [[file, count]] : [];
			}),
		);
		expect(found).toEqual(ALLOWED);
	});

	it("deletes images only in the places listed here", () => {
		const files = execFileSync(
			"git",
			["ls-files", "src/server", "--cached", "--others", "--exclude-standard"],
			{ encoding: "utf8" },
		)
			.split("\n")
			.filter((file) => /\.ts$/.test(file) && !/\.test\.ts$/.test(file));
		const found = Object.fromEntries(
			files.flatMap((file) => {
				const count =
					readFileSync(file, "utf8").match(/vms\.snapshots\s*\.delete\(/g)
						?.length ?? 0;
				return count ? [[file, count]] : [];
			}),
		);
		expect(found).toEqual(IMAGES_ALLOWED);
	});

	it("keeps a project's current image", async () => {
		const remove = vi.fn(async () => undefined);
		const client = {
			vms: { snapshots: { delete: remove } },
		} as unknown as Freestyle;
		expect(await deleteUnusedSnapshot(client, "sh-1", async () => true)).toBe(
			false,
		);
		expect(remove).not.toHaveBeenCalled();
		expect(await deleteUnusedSnapshot(client, "sh-1", async () => false)).toBe(
			true,
		);
	});

	it("keeps a project's current build machine, whatever the cleanup thought", async () => {
		const remove = vi.fn(async () => undefined);
		const client = {
			vms: { ref: () => ({ delete: remove }) },
		} as unknown as Freestyle;
		await expect(
			deleteUnusedVm(client, "vm-1", async () => true),
		).rejects.toBeInstanceOf(MachineStillInUse);
		expect(remove).not.toHaveBeenCalled();
		await deleteUnusedVm(client, "vm-1", async () => false);
		expect(remove).toHaveBeenCalledOnce();
	});
});
