import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	truncate,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import {
	CHECKPOINT_LIMIT,
	CheckpointTooLarge,
	exportGuestCheckpoint,
	restoreGuestCheckpoint,
} from "./guest";

const exec = promisify(execFile);
const host = {
	exec: async (command: string) => {
		try {
			const r = await exec("bash", ["-c", command]);
			return { ...r, exitCode: 0 };
		} catch (error) {
			const failed = error as { code: number; stdout: string };
			return {
				exitCode: failed.code,
				stdout: failed.stdout,
				stderr: "failed",
			};
		}
	},
	writeTextFile: (path: string, contents: string) => writeFile(path, contents),
	readTextFile: (path: string) => readFile(path, "utf8"),
};

it("restores a shallow checkout without inventing missing parent history", async () => {
	const temp = await mkdtemp(join(tmpdir(), "checkpoint-shallow-test-"));
	try {
		const source = join(temp, "source");
		const repo = join(temp, "repo");
		await mkdir(source);
		const git = (...args: string[]) => exec("git", ["-C", source, ...args]);
		await git("init", "-b", "main");
		for (const text of ["first", "second"]) {
			await writeFile(join(source, "file"), text);
			await git("add", ".");
			await git(
				"-c",
				"user.name=Test",
				"-c",
				"user.email=test@example.invalid",
				"commit",
				"-m",
				text,
			);
		}
		await exec("git", ["clone", "--depth=1", `file://${source}`, repo]);
		const { payload } = await exportGuestCheckpoint(
			host,
			[repo],
			null,
			join(temp, "export.json"),
		);
		await rm(repo, { recursive: true });
		await restoreGuestCheckpoint(
			host,
			payload,
			[repo],
			null,
			join(temp, "restore.json"),
		);
		expect(await readFile(join(repo, "file"), "utf8")).toBe("second");
		expect(
			(
				await exec("git", ["-C", repo, "rev-parse", "--is-shallow-repository"])
			).stdout.trim(),
		).toBe("true");
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
});

it("restores committed, staged, unstaged and untracked work without copying auth or dependencies", async () => {
	const temp = await mkdtemp(join(tmpdir(), "checkpoint-test-"));
	try {
		const repo = join(temp, "repo");
		await mkdir(repo);
		const git = (...args: string[]) => exec("git", ["-C", repo, ...args]);
		await git("init", "-b", "main");
		await writeFile(join(repo, "file.txt"), "base\n");
		await writeFile(join(repo, ".gitignore"), ".env\nnode_modules\n");
		await git("add", ".");
		await git(
			"-c",
			"user.name=Test",
			"-c",
			"user.email=test@example.invalid",
			"commit",
			"-m",
			"base",
		);
		await writeFile(join(repo, "file.txt"), "staged\n");
		await git("add", "file.txt");
		await writeFile(join(repo, "file.txt"), "unstaged\n");
		await writeFile(join(repo, "new.txt"), "new\n");
		await writeFile(join(repo, ".env"), "SECRET_DO_NOT_COPY");
		const native = join(temp, "native");
		await mkdir(join(native, "home/.codex/sessions"), { recursive: true });
		await writeFile(
			join(native, "home/.codex/auth.json"),
			"REFRESH_DO_NOT_COPY",
		);
		await writeFile(
			join(native, "home/.codex/sessions/thread.jsonl"),
			"history",
		);
		const { payload } = await exportGuestCheckpoint(
			host,
			[repo],
			native,
			join(temp, "export.json"),
		);
		expect(payload).not.toContain("auth.json");
		expect(payload).not.toContain("SECRET_DO_NOT_COPY");
		await rm(repo, { recursive: true });
		await rm(native, { recursive: true });
		await restoreGuestCheckpoint(
			host,
			payload,
			[repo],
			native,
			join(temp, "restore.json"),
		);
		expect(await readFile(join(repo, "file.txt"), "utf8")).toBe("unstaged\n");
		expect((await git("show", ":file.txt")).stdout).toBe("staged\n");
		expect(await readFile(join(repo, "new.txt"), "utf8")).toBe("new\n");
		expect(
			await readFile(join(native, "home/.codex/sessions/thread.jsonl"), "utf8"),
		).toBe("history");
		await expect(
			readFile(join(native, "home/.codex/auth.json")),
		).rejects.toThrow();
		const corrupted = JSON.parse(payload);
		corrupted.repositories[0].files["../escape"] = "eA==";
		await expect(
			restoreGuestCheckpoint(
				host,
				JSON.stringify(corrupted),
				[repo],
				native,
				join(temp, "malicious.json"),
			),
		).rejects.toThrow("restore failed");
		expect(await readFile(join(repo, "file.txt"), "utf8")).toBe("unstaged\n");
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
});

it("leaves untracked regenerable folders out of the export and keeps every other file", async () => {
	const temp = await mkdtemp(join(tmpdir(), "checkpoint-regen-test-"));
	try {
		const repo = join(temp, "repo");
		await mkdir(repo);
		const git = (...args: string[]) => exec("git", ["-C", repo, ...args]);
		await git("init", "-b", "main");
		await writeFile(join(repo, "tracked.txt"), "one");
		await git("add", ".");
		await git(
			"-c",
			"user.name=Test",
			"-c",
			"user.email=test@example.invalid",
			"commit",
			"-m",
			"first",
		);
		// No .gitignore, as in a project that never made one.
		for (const dir of [
			"node_modules/a",
			"packages/app/node_modules/b",
			".next/cache",
			"src",
			"build",
		])
			await mkdir(join(repo, dir), { recursive: true });
		for (const file of [
			"node_modules/a/index.js",
			"packages/app/node_modules/b/index.js",
			".next/cache/blob",
			"src/main.ts",
			"build/hand-written.sh",
			"node_modules_notes.txt",
		])
			await writeFile(join(repo, file), file);
		const payload = JSON.parse(
			(await exportGuestCheckpoint(host, [repo], null, join(temp, "e.json")))
				.payload,
		);
		expect(Object.keys(payload.repositories[0].files).sort()).toEqual([
			"build/hand-written.sh",
			"node_modules_notes.txt",
			"src/main.ts",
		]);
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
});

/** GitHub, a machine image cloned from it, and a chat's machine made from that image. */
async function project(temp: string) {
	const git = (cwd: string, ...args: string[]) =>
		exec("git", [
			"-C",
			cwd,
			"-c",
			"user.name=Test",
			"-c",
			"user.email=test@example.invalid",
			...args,
		]);
	const github = join(temp, "github");
	await mkdir(github);
	await git(github, "init", "-q", "-b", "main");
	await writeFile(join(github, ".gitignore"), ".env\nnode_modules\ndata\n");
	await writeFile(join(github, "file.txt"), "base\n");
	await git(github, "add", ".");
	await git(github, "commit", "-qm", "base");
	const machine = async (name: string) => {
		const home = join(temp, name);
		await mkdir(home);
		await git(temp, "clone", "-q", github, join(home, "repo"));
		await mkdir(join(home, "repo/node_modules/a"), { recursive: true });
		await writeFile(join(home, "repo/node_modules/a/index.js"), "installed");
		await writeFile(join(home, "repo/.env"), "FROM_THE_IMAGE");
		return { home, repo: join(home, "repo") };
	};
	return { git, github, machine };
}

/** The saved work, moved to another machine's folder; without the whole history when `large`. */
function movedTo(payload: string, repo: string, large = true) {
	const data = JSON.parse(payload);
	data.repositories[0].path = repo;
	if (large) data.repositories[0].bundle = "";
	return JSON.stringify(data);
}

async function inTemp(run: (temp: string) => Promise<void>) {
	const temp = await mkdtemp(join(tmpdir(), "checkpoint-added-"));
	try {
		await run(temp);
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
}

it("a project too large to copy whole keeps the chat's commits, branches and edits", async () => {
	await inTemp(async (temp) => {
		const { git, machine } = await project(temp);
		const old = await machine("old");
		await git(old.repo, "update-ref", "refs/ytimesy/base", "HEAD");
		await git(old.repo, "branch", "other");
		await git(old.repo, "checkout", "-qb", "feature");
		await writeFile(join(old.repo, "committed.txt"), "committed");
		await git(old.repo, "add", ".");
		await git(old.repo, "commit", "-qm", "work");
		await writeFile(join(old.repo, "file.txt"), "staged\n");
		await git(old.repo, "add", "file.txt");
		await writeFile(join(old.repo, "file.txt"), "unstaged\n");
		await writeFile(join(old.repo, "new.txt"), "new");
		const { payload } = await exportGuestCheckpoint(
			host,
			[old.repo],
			null,
			join(temp, "e.json"),
			{ baseBranches: { [old.repo]: "main" }, home: old.home },
		);
		expect(payload).not.toContain("FROM_THE_IMAGE");
		const fresh = await machine("fresh");
		await writeFile(join(fresh.repo, "stray.txt"), "not the chat's");
		const restored = await restoreGuestCheckpoint(
			host,
			movedTo(payload, fresh.repo),
			[fresh.repo],
			null,
			join(temp, "r.json"),
			{ home: fresh.home },
		);
		expect(restored).toEqual({ complete: true });
		const read = (name: string) => readFile(join(fresh.repo, name), "utf8");
		expect(await read("committed.txt")).toBe("committed");
		expect(await read("file.txt")).toBe("unstaged\n");
		expect((await git(fresh.repo, "show", ":file.txt")).stdout).toBe(
			"staged\n",
		);
		expect(await read("new.txt")).toBe("new");
		// What the machine came with stays; what the chat never had goes.
		expect(await read("node_modules/a/index.js")).toBe("installed");
		await expect(read("stray.txt")).rejects.toThrow();
		const refs = async (repo: string) =>
			(
				await git(
					repo,
					"for-each-ref",
					"--format=%(refname) %(objectname)",
					"refs/heads",
					"refs/ytimesy",
				)
			).stdout;
		expect(await refs(fresh.repo)).toBe(await refs(old.repo));
		expect(
			(await git(fresh.repo, "symbolic-ref", "--short", "HEAD")).stdout.trim(),
		).toBe("feature");
		expect((await git(fresh.repo, "status", "--porcelain")).stdout).toBe(
			(await git(old.repo, "status", "--porcelain")).stdout,
		);
	});
});

it("says when the new machine is missing something the copy leaves out", async () => {
	await inTemp(async (temp) => {
		const { git, machine } = await project(temp);
		const cases: [
			string,
			(m: { home: string; repo: string }) => Promise<void>,
		][] = [
			["env", (m) => writeFile(join(m.repo, ".env"), "CHANGED")],
			[
				"database",
				async (m) => {
					await mkdir(join(m.repo, "data"));
					await writeFile(join(m.repo, "data/app.sqlite"), "rows");
				},
			],
			["outside", (m) => writeFile(join(m.home, "notes.md"), "mine")],
			[
				"worktree",
				async (m) => {
					await git(
						m.repo,
						"worktree",
						"add",
						"-qb",
						"helper",
						join(m.home, ".helper"),
					);
				},
			],
		];
		for (const [name, change] of cases) {
			const old = await machine(`old-${name}`);
			await change(old);
			const { payload } = await exportGuestCheckpoint(
				host,
				[old.repo],
				null,
				join(temp, "e.json"),
				{ baseBranches: { [old.repo]: "main" }, home: old.home },
			);
			const fresh = await machine(`fresh-${name}`);
			expect(
				await restoreGuestCheckpoint(
					host,
					movedTo(payload, fresh.repo),
					[fresh.repo],
					null,
					join(temp, "r.json"),
					{ home: fresh.home },
				),
				name,
			).toEqual({ complete: false });
		}
	});
});

it("an image older than the work says so and is left as it was", async () => {
	await inTemp(async (temp) => {
		const { git, github, machine } = await project(temp);
		const fresh = await machine("fresh");
		await writeFile(join(github, "file.txt"), "newer\n");
		await git(github, "commit", "-qam", "newer");
		const old = await machine("old");
		await writeFile(join(old.repo, "committed.txt"), "committed");
		await git(old.repo, "add", ".");
		await git(old.repo, "commit", "-qm", "work");
		const { payload } = await exportGuestCheckpoint(
			host,
			[old.repo],
			null,
			join(temp, "e.json"),
			{ baseBranches: { [old.repo]: "main" } },
		);
		const before = (await git(fresh.repo, "rev-parse", "HEAD")).stdout;
		const exitCodes = {
			...host,
			exec: async (command: string) => {
				try {
					return { ...(await exec("bash", ["-c", command])), exitCode: 0 };
				} catch (error) {
					const failed = error as { code: number; stdout: string };
					return { exitCode: failed.code, stdout: failed.stdout, stderr: "" };
				}
			},
		};
		await expect(
			restoreGuestCheckpoint(
				exitCodes,
				movedTo(payload, fresh.repo),
				[fresh.repo],
				null,
				join(temp, "r.json"),
			),
		).rejects.toThrow("older than the saved work");
		expect((await git(fresh.repo, "rev-parse", "HEAD")).stdout).toBe(before);
		// A small project's copy also holds its whole history: that is used.
		await restoreGuestCheckpoint(
			exitCodes,
			movedTo(payload, fresh.repo, false),
			[fresh.repo],
			null,
			join(temp, "r.json"),
		);
		expect(await readFile(join(fresh.repo, "file.txt"), "utf8")).toBe(
			"newer\n",
		);
	});
});

/** Saves `old`'s work within `limit` and restores it on a machine of the same project. */
async function moveWithin(
	limit: number,
	temp: string,
	old: { home: string; repo: string },
	fresh: { home: string; repo: string },
) {
	const exported = await exportGuestCheckpoint(
		host,
		[old.repo],
		null,
		join(temp, "e.json"),
		{ baseBranches: { [old.repo]: "main" }, home: old.home, limit },
	);
	expect(exported.payload.length).toBeLessThanOrEqual(limit);
	const restored = await restoreGuestCheckpoint(
		host,
		movedTo(exported.payload, fresh.repo, false),
		[fresh.repo],
		null,
		join(temp, "r.json"),
		{ home: fresh.home },
	);
	return { ...exported, restored };
}

it("a file too large for the copy is named, and everything else is saved and restored", async () => {
	await inTemp(async (temp) => {
		const { git, machine } = await project(temp);
		const old = await machine("old");
		await writeFile(join(old.repo, "committed.txt"), "committed");
		await git(old.repo, "add", ".");
		await git(old.repo, "commit", "-qm", "work");
		await writeFile(join(old.repo, "file.txt"), "edited\n");
		await writeFile(join(old.repo, "new.ts"), "new");
		// Sparse: far larger than the memory an export may use, no disk needed.
		await writeFile(join(old.repo, "model.bin"), "");
		await truncate(join(old.repo, "model.bin"), 50_000_000_000);
		await writeFile(join(old.repo, "medium.bin"), "x".repeat(300_000));
		const fresh = await machine("fresh");
		const moved = await moveWithin(200_000, temp, old, fresh);
		expect(moved.complete).toBe(false);
		expect(moved.restored).toEqual({
			complete: false,
			leftOut: {
				files: [
					{
						repository: old.repo,
						name: "model.bin",
						bytes: 50_000_000_000,
						why: "too-large",
					},
					{
						repository: old.repo,
						name: "medium.bin",
						bytes: 300_000,
						why: "too-large",
					},
				],
				more: 0,
			},
		});
		const read = (name: string) => readFile(join(fresh.repo, name), "utf8");
		expect(await read("committed.txt")).toBe("committed");
		expect(await read("file.txt")).toBe("edited\n");
		expect(await read("new.ts")).toBe("new");
		await expect(read("model.bin")).rejects.toThrow();
	});
});

it("a large changed file never keeps the other edits from being saved", async () => {
	await inTemp(async (temp) => {
		const { git, machine } = await project(temp);
		const old = await machine("old");
		// Not compressible: a diff of it is as large as the file.
		const noise = randomBytes(1_500_000);
		await writeFile(join(old.repo, "staged [1].bin"), noise);
		await git(old.repo, "add", "staged [1].bin");
		await writeFile(join(old.repo, "file.txt"), "edited\n");
		await writeFile(join(old.repo, "staged.ts"), "staged");
		await git(old.repo, "add", "staged.ts");
		const fresh = await machine("fresh");
		const { restored } = await moveWithin(400_000, temp, old, fresh);
		expect(restored.leftOut?.files.map(({ name }) => name)).toEqual([
			"staged [1].bin",
		]);
		expect(await readFile(join(fresh.repo, "file.txt"), "utf8")).toBe(
			"edited\n",
		);
		expect((await git(fresh.repo, "show", ":staged.ts")).stdout).toBe("staged");
	});
});

it("links, nested repositories and unreadable files are named instead of failing the copy", async () => {
	await inTemp(async (temp) => {
		const { git, machine } = await project(temp);
		const old = await machine("old");
		await symlink("/etc/hosts", join(old.repo, "link"));
		await mkdir(join(old.repo, "nested"));
		await git(join(old.repo, "nested"), "init", "-q");
		await writeFile(join(old.repo, "nested/inner.txt"), "inner");
		await writeFile(join(old.repo, "locked.txt"), "locked");
		await chmod(join(old.repo, "locked.txt"), 0o000);
		await writeFile(join(old.repo, "new.ts"), "new");
		const fresh = await machine("fresh");
		const { complete, restored } = await moveWithin(
			CHECKPOINT_LIMIT,
			temp,
			old,
			fresh,
		);
		expect(complete).toBe(false);
		expect(
			Object.fromEntries(
				(restored.leftOut?.files ?? []).map(({ name, why }) => [name, why]),
			),
		).toEqual({
			link: "link",
			"nested/": "folder",
			"locked.txt": "unreadable",
		});
		expect(await readFile(join(fresh.repo, "new.ts"), "utf8")).toBe("new");
	});
});

it("names at most 200 files and counts the rest", async () => {
	await inTemp(async (temp) => {
		const { machine } = await project(temp);
		const old = await machine("old");
		await Promise.all(
			Array.from({ length: 230 }, (_, index) =>
				symlink("target", join(old.repo, `link-${index}`)),
			),
		);
		const { restored } = await moveWithin(
			CHECKPOINT_LIMIT,
			temp,
			old,
			await machine("fresh"),
		);
		expect(restored.leftOut?.files).toHaveLength(200);
		expect(restored.leftOut?.more).toBe(30);
	});
});

it("a home folder that cannot be read never fails the copy, which then does not count as everything", async () => {
	await inTemp(async (temp) => {
		const { machine } = await project(temp);
		const old = await machine("old");
		await writeFile(join(old.repo, "new.ts"), "new");
		const fresh = await machine("fresh");
		const { complete, restored } = await moveWithin(
			CHECKPOINT_LIMIT,
			temp,
			{ ...old, home: join(temp, "no-such-home") },
			fresh,
		);
		expect(complete).toBe(true);
		expect(restored).toEqual({ complete: false });
		expect(await readFile(join(fresh.repo, "new.ts"), "utf8")).toBe("new");
	});
});

it("commits over the limit fail by name, as they cannot be split", async () => {
	await inTemp(async (temp) => {
		const { git, machine } = await project(temp);
		const old = await machine("old");
		await writeFile(join(old.repo, "big.bin"), randomBytes(500_000));
		await git(old.repo, "add", ".");
		await git(old.repo, "commit", "-qm", "big");
		await expect(
			moveWithin(200_000, temp, old, await machine("fresh")),
		).rejects.toThrow(new CheckpointTooLarge("commits"));
	});
});

it("a killed export says its exit code and the step it reached", async () => {
	await expect(
		exportGuestCheckpoint(
			{
				...host,
				exec: async (command) =>
					command.startsWith("rm ")
						? { exitCode: 0, stdout: "", stderr: "" }
						: {
								exitCode: 137,
								stdout: "checkpoint-step:commits\ncheckpoint-step:files\n",
								stderr: "",
							},
			},
			["/repo"],
			null,
			"/tmp/e.json",
		),
	).rejects.toThrow(/Exit 137 after 0 s at step files\./);
});
