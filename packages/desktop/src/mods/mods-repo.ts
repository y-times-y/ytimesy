import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * The person's customizations on this computer: plain files in a folder the
 * app owns (`<userData>/mods`), kept in a local git repo so every change can
 * be undone, listed and restored. User styles are `styles/*.css`; mods and
 * plugins are folders with a `mod.json` (mods-folder.ts).
 *
 * The repo is the app's own, not the person's: commits carry a non-routable
 * address (the `.invalid` TLD never resolves, so no account can claim it),
 * and the person's git configuration (hooks, signing, identity) is not read.
 * Nothing here touches the network.
 */

export function modsDirectory(userData: string) {
	return path.join(userData, "mods");
}

export type GuideFile = { readonly path: string; readonly text: string };
export type UserStyle = { readonly path: string; readonly css: string };
export type HistoryEntry = {
	readonly hash: string;
	readonly label: string;
	readonly at: number;
};

const STYLE_FOLDER = "styles";
const MAX_STYLE_BYTES = 256 * 1024;
const MAX_STYLES = 64;
const GIT_TIMEOUT_MS = 20_000;
const SETUP_MESSAGE = "Set up customizations";
const GIT_ENV = {
	GIT_AUTHOR_NAME: "ytimesy mods",
	GIT_AUTHOR_EMAIL: "mods@ytimesy.invalid",
	GIT_COMMITTER_NAME: "ytimesy mods",
	GIT_COMMITTER_EMAIL: "mods@ytimesy.invalid",
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_SYSTEM: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_TERMINAL_PROMPT: "0",
	GIT_OPTIONAL_LOCKS: "0",
};
const COMMIT = /^[0-9a-f]{7,40}$/;

export function gitIn(root: string) {
	const env = { ...process.env, ...GIT_ENV };
	return (args: readonly string[]) =>
		new Promise<string>((resolve, reject) =>
			execFile(
				"git",
				[
					"-c",
					"core.hooksPath=/dev/null",
					"-c",
					"commit.gpgsign=false",
					...args,
				],
				{
					cwd: root,
					env,
					timeout: GIT_TIMEOUT_MS,
					maxBuffer: 16 * 1024 * 1024,
				},
				(error, stdout, stderr) =>
					error
						? reject(
								new Error(
									`git ${args[0]}: ${String(stderr || error.message).trim()}`,
								),
							)
						: resolve(String(stdout).trim()),
			),
		);
}

/** A relative path inside the repo (no `..`, not absolute, never `.git`). */
export function insideRepo(root: string, relative: string) {
	if (!relative || path.isAbsolute(relative) || relative.includes("\0"))
		throw new Error("Not a path inside the mods folder.");
	const target = path.resolve(root, relative);
	const back = path.relative(root, target);
	if (!back || back.startsWith("..") || path.isAbsolute(back))
		throw new Error("Not a path inside the mods folder.");
	if (back.split(path.sep)[0] === ".git")
		throw new Error("Not a path inside the mods folder.");
	return back.split(path.sep).join("/");
}

/** One change at a time: git refuses two writers on one index. */
function serialized() {
	let tail: Promise<unknown> = Promise.resolve();
	return <T>(work: () => Promise<T>): Promise<T> => {
		const next = tail.then(work, work);
		tail = next.catch(() => undefined);
		return next;
	};
}

/** `styles/*.css` under `root` in name order; a file too large, or past the count, is left out. */
export function readStylesIn(root: string): UserStyle[] {
	const folder = path.join(root, STYLE_FOLDER);
	let names: string[] = [];
	try {
		names = fs.readdirSync(folder).filter((name) => name.endsWith(".css"));
	} catch {
		return [];
	}
	return names
		.sort()
		.slice(0, MAX_STYLES)
		.flatMap((name) => {
			const file = path.join(folder, name);
			try {
				const stat = fs.lstatSync(file);
				if (!stat.isFile() || stat.size > MAX_STYLE_BYTES) return [];
				return [
					{
						path: `${STYLE_FOLDER}/${name}`,
						css: fs.readFileSync(file, "utf8"),
					},
				];
			} catch {
				return [];
			}
		});
}

export async function openModsRepo(root: string, guide: readonly GuideFile[]) {
	fs.mkdirSync(path.join(root, STYLE_FOLDER), { recursive: true });
	const git = gitIn(root);
	const locked = serialized();
	const dirty = async () =>
		Boolean(await git(["status", "--porcelain=v1", "--untracked-files=all"]));
	const commitAll = async (message: string) => {
		await git(["add", "-A"]);
		await git([
			"commit",
			"--quiet",
			"--allow-empty-message",
			"-m",
			message.slice(0, 200),
		]);
		return git(["rev-parse", "HEAD"]);
	};
	const pin = async (hash: string) => {
		// A version undone or replaced stays reachable, so its history entry restores.
		if (COMMIT.test(hash))
			await git(["update-ref", `refs/mods/kept/${hash}`, hash]);
	};

	if (!fs.existsSync(path.join(root, ".git")))
		await git(["init", "--quiet", "-b", "main"]);
	const keep = path.join(root, STYLE_FOLDER, ".gitkeep");
	if (!fs.existsSync(keep)) fs.writeFileSync(keep, "");
	let guideChanged = false;
	for (const file of guide) {
		const target = path.join(root, insideRepo(root, file.path));
		const now = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null;
		if (now === file.text) continue;
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, file.text);
		guideChanged = true;
	}
	const hasHead = await git(["rev-parse", "--verify", "HEAD"]).then(
		() => true,
		() => false,
	);
	if (!hasHead) await commitAll(SETUP_MESSAGE);
	else if (guideChanged) {
		// Only the guide is recorded: the person's own unsaved edits stay unsaved.
		await git(["add", "--", ...guide.map((file) => file.path)]);
		await git(["commit", "--quiet", "-m", "Updated the guide"]);
	}

	const firstCommit = await git(["rev-list", "--max-parents=0", "HEAD"]);

	return {
		root,
		git,
		locked,
		/** `styles/*.css` in name order; a file too large, or past the count, is left out. */
		readStyles: (): UserStyle[] => readStylesIn(root),
		/** Whether anything changed since the last saved version. */
		dirty,
		/** Drops the unsaved changes: the folder is the last saved version again. */
		discard: () =>
			locked(async () => {
				await git(["reset", "--quiet", "--hard", "HEAD"]);
				await git(["clean", "-fdq"]);
			}),
		/**
		 * How big the unsaved change is: files, lines added plus removed, whether
		 * a mod is new, and how many custom properties it sets (a theme sets many).
		 */
		changeSize: async () => {
			const numstat = await git(["diff", "HEAD", "--numstat"]);
			const added = await git(["diff", "HEAD", "-U0", "--no-color"]);
			const others = await git(["ls-files", "--others", "--exclude-standard"]);
			let files = 0;
			let lines = 0;
			for (const row of numstat.split("\n").filter(Boolean)) {
				const [plus = "0", minus = "0"] = row.split("\t");
				files++;
				lines += (Number(plus) || 0) + (Number(minus) || 0);
			}
			const customProperty = /^\s*--[\w-]+\s*:/;
			let themeVars = [...added.split("\n")].filter(
				(line) => line.startsWith("+") && customProperty.test(line.slice(1)),
			).length;
			let newMod = false;
			for (const name of others.split("\n").filter(Boolean)) {
				files++;
				if (/^[^/]+\/mod\.json$/.test(name)) newMod = true;
				try {
					const text = fs.readFileSync(path.join(root, name), "utf8");
					const rows = text.replace(/\n$/, "").split("\n");
					lines += rows.length;
					themeVars += rows.filter((row) => customProperty.test(row)).length;
				} catch {
					// Unreadable or gone: it still counts as a file.
				}
			}
			return { files, lines, newMod, themeVars };
		},
		/**
		 * The unsaved changes as a cheap fingerprint: git's list plus each listed
		 * file's content hash, so writing the same file again moves it too.
		 */
		status: async () => {
			const listed = await git([
				"status",
				"--porcelain=v1",
				"--untracked-files=all",
			]);
			const hashes = listed
				.split("\n")
				.filter(Boolean)
				.map((row) => {
					const name = row.slice(3).replace(/^.* -> /, "");
					try {
						return createHash("sha1")
							.update(fs.readFileSync(path.join(root, name)))
							.digest("hex");
					} catch {
						return "gone";
					}
				});
			return `${listed}\n${hashes.join("\n")}`;
		},
		/**
		 * The last saved version's files in a fresh folder (read, then
		 * removed by `done`): what the page showed before the unsaved changes.
		 */
		saved: async () => {
			const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mods-saved-"));
			const tar = path.join(temp, "saved.tar");
			const tree = path.join(temp, "tree");
			fs.mkdirSync(tree);
			await git(["archive", "--format=tar", "-o", tar, "HEAD"]);
			await new Promise<void>((resolve, reject) =>
				execFile(
					"tar",
					["-xf", tar, "-C", tree],
					{ timeout: GIT_TIMEOUT_MS },
					(error) => (error ? reject(error) : resolve()),
				),
			);
			return {
				root: tree,
				done: () => fs.rmSync(temp, { recursive: true, force: true }),
			};
		},
		/** Commits everything that changed under this label (one per agent turn). */
		checkpoint: (label: string) =>
			locked(async () => {
				if (!(await dirty())) return { committed: false as const };
				return { committed: true as const, hash: await commitAll(label) };
			}),
		/**
		 * Unsaved edits go first; with none, the last checkpoint. The set-up
		 * commit is never undone.
		 */
		undo: () =>
			locked(async (): Promise<{ undone: string | null }> => {
				if (await dirty()) {
					await git(["reset", "--quiet", "--hard", "HEAD"]);
					await git(["clean", "-fdq"]);
					return { undone: "Unsaved changes" };
				}
				const head = await git(["rev-parse", "HEAD"]);
				if (head === firstCommit) return { undone: null };
				const label = await git(["log", "-1", "--format=%s"]);
				await pin(head);
				await git(["reset", "--quiet", "--hard", "HEAD~1"]);
				return { undone: label };
			}),
		/** Newest first; with a path, only the versions that changed it. */
		history: async (relative?: string, limit = 30): Promise<HistoryEntry[]> => {
			const scope = relative ? ["--", insideRepo(root, relative)] : [];
			const out = await git([
				"log",
				`--max-count=${limit}`,
				"--format=%H%x1f%ct%x1f%s",
				...scope,
			]);
			return out
				.split("\n")
				.filter(Boolean)
				.map((line) => {
					const [hash = "", at = "0", label = ""] = line.split("\u001f");
					return { hash, at: Number(at) * 1000, label };
				});
		},
		/** Puts one file or folder back as it was in that version (gone if it did not exist), as a new version. */
		restore: (relative: string, hash: string) =>
			locked(async () => {
				const scoped = insideRepo(root, relative);
				if (!COMMIT.test(hash))
					throw new Error("Not a version of the mods folder.");
				await git(["rev-parse", "--verify", `${hash}^{commit}`]);
				await pin(await git(["rev-parse", "HEAD"]));
				const existed = await git(["cat-file", "-e", `${hash}:${scoped}`]).then(
					() => true,
					() => false,
				);
				fs.rmSync(path.join(root, scoped), { recursive: true, force: true });
				if (existed) await git(["checkout", hash, "--", scoped]);
				const label = `Restored ${scoped}`;
				return (await dirty())
					? { hash: await commitAll(label) }
					: { hash: null };
			}),
	};
}

export type ModsRepo = Awaited<ReturnType<typeof openModsRepo>>;
