import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { decidePermission, insideWorktree } from "./acp-permissions";

let base: string;
let worktree: string;
beforeEach(() => {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-perm-")));
	worktree = path.join(base, "wt");
	fs.mkdirSync(path.join(worktree, "src"), { recursive: true });
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const options = [
	{ optionId: "yes", kind: "allow_once" },
	{ optionId: "always", kind: "allow_always" },
	{ optionId: "no", kind: "reject_once" },
];

it("a path is inside when it is the worktree or below it, relative or not, written or not yet", () => {
	expect(insideWorktree(worktree, worktree)).toBe(true);
	expect(insideWorktree(worktree, path.join(worktree, "src", "a.ts"))).toBe(
		true,
	);
	expect(insideWorktree(worktree, "src/new/dir/file.ts")).toBe(true);
	expect(insideWorktree(worktree, "./a.ts")).toBe(true);
});

it("a path is outside when it climbs out, is absolute elsewhere, shares only a name prefix, or is empty", () => {
	expect(insideWorktree(worktree, "../secret")).toBe(false);
	expect(insideWorktree(worktree, "src/../../secret")).toBe(false);
	expect(insideWorktree(worktree, "/etc/hosts")).toBe(false);
	expect(insideWorktree(worktree, `${worktree}-other/file`)).toBe(false);
	expect(insideWorktree(worktree, "")).toBe(false);
	expect(insideWorktree(worktree, "a\0b")).toBe(false);
});

it("a symlink inside the worktree that points out is outside", () => {
	const secret = path.join(base, "secret.txt");
	fs.writeFileSync(secret, "x");
	fs.symlinkSync(secret, path.join(worktree, "link.txt"));
	fs.symlinkSync(base, path.join(worktree, "dir-link"));
	expect(insideWorktree(worktree, "link.txt")).toBe(false);
	expect(insideWorktree(worktree, "dir-link/new.txt")).toBe(false);
});

it("allows once for an action inside the worktree, never always", () => {
	const decision = decidePermission(worktree, {
		toolCall: {
			kind: "edit",
			locations: [{ path: path.join(worktree, "src", "a.ts") }],
		},
		options,
	});
	expect(decision).toEqual({
		allow: true,
		outcome: { outcome: "selected", optionId: "yes" },
	});
});

it("refuses with the reject option when any named path is outside", () => {
	for (const toolCall of [
		{ locations: [{ path: "/etc/hosts" }] },
		{ locations: [{ path: path.join(worktree, "a") }, { path: "/tmp/x" }] },
		{ content: [{ type: "diff", path: "../x", newText: "" }] },
		{ rawInput: { file_path: "/Users/someone/.ssh/id_rsa" } },
	]) {
		const decision = decidePermission(worktree, { toolCall, options });
		expect(decision.allow).toBe(false);
		expect(decision.outcome).toEqual({ outcome: "selected", optionId: "no" });
		expect(decision.reason).toContain("outside");
	}
});

it("cancels when it must refuse and no reject option exists, and refuses when only allow-always is offered", () => {
	expect(
		decidePermission(worktree, {
			toolCall: { locations: [{ path: "/etc/hosts" }] },
			options: [{ optionId: "yes", kind: "allow_once" }],
		}).outcome,
	).toEqual({ outcome: "cancelled" });
	const only = decidePermission(worktree, {
		toolCall: {},
		options: [{ optionId: "always", kind: "allow_always" }],
	});
	expect(only.allow).toBe(false);
});

it("a request with no paths (a shell command) is allowed inside the worktree rule", () => {
	expect(
		decidePermission(worktree, {
			toolCall: { kind: "execute", rawInput: { command: "ls" } },
			options,
		}).allow,
	).toBe(true);
});

it("malformed options and tool calls are refused, not thrown on", () => {
	expect(decidePermission(worktree, {}).allow).toBe(false);
	expect(
		decidePermission(worktree, { toolCall: "x", options: [null, 4, {}] }).allow,
	).toBe(false);
});
