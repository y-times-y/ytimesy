import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseModManifest } from "../../../../src/domain/mod-manifest.ts";
import type { ModSource } from "../../../../src/domain/mod-registry.ts";
import type { ModsRepo } from "./mods-repo.ts";

/**
 * The mods and plugins in the mods folder: each a top-level folder with a
 * `mod.json`. Here: reading them for the page (text files, bounded), the
 * last version that loaded cleanly (kept as a commit under refs/mods/good/,
 * without moving the branch), going back to it after a crash, reset, remove,
 * add, and install from a git address.
 */

const RESERVED = new Set(["styles", "node_modules"]);
const MAX_FILES = 64;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_MOD_BYTES = 2 * 1024 * 1024;
const TEXT_FILE = /\.(json|js|mjs|cjs|html|css|md|txt|svg)$/i;
const FOLDER = /^[a-z0-9][a-z0-9-]{0,39}$/;
const CLONE_TIMEOUT_MS = 60_000;

function modFolders(root: string) {
	try {
		return fs
			.readdirSync(root, { withFileTypes: true })
			.filter(
				(entry) =>
					entry.isDirectory() &&
					!entry.name.startsWith(".") &&
					!RESERVED.has(entry.name) &&
					fs.existsSync(path.join(root, entry.name, "mod.json")),
			)
			.map((entry) => entry.name)
			.sort();
	} catch {
		return [];
	}
}

/** Every mod and plugin folder under `root` with its text files (the page loads them). */
export function readModSources(root: string): ModSource[] {
	return modFolders(root).map((folder) => ({
		folder,
		files: readModFiles(path.join(root, folder)),
	}));
}

/** A mod folder's text files (no links, no hidden files, bounded in count and size). */
export function readModFiles(folder: string): Record<string, string> {
	const files: Record<string, string> = {};
	let total = 0;
	const walk = (dir: string, prefix: string) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			if (Object.keys(files).length >= MAX_FILES) return;
			if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
			const full = path.join(dir, entry.name);
			const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				walk(full, relative);
				continue;
			}
			if (!entry.isFile() || !TEXT_FILE.test(entry.name)) continue;
			const size = fs.statSync(full).size;
			if (size > MAX_FILE_BYTES || total + size > MAX_MOD_BYTES) continue;
			total += size;
			files[relative] = fs.readFileSync(full, "utf8");
		}
	};
	try {
		walk(folder, "");
	} catch {
		// unreadable: what was read stays
	}
	return files;
}

/** Copies a mod's files (no .git, no links) into the target folder, replacing it. */
function copyMod(from: string, to: string) {
	fs.rmSync(to, { recursive: true, force: true });
	fs.mkdirSync(to, { recursive: true });
	for (const [relative, text] of Object.entries(readModFiles(from))) {
		const target = path.join(to, relative);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, text);
	}
}

/** What a git address may be: https, or a local repository (a file: address or an absolute path). */
export function installSource(address: string): string | null {
	const trimmed = address.trim();
	if (/^https:\/\/[^\s@]+$/i.test(trimmed)) return trimmed;
	if (/^file:\/\/\/[^\s]+$/i.test(trimmed)) return trimmed;
	if (path.isAbsolute(trimmed) && !/\s/.test(trimmed)) return trimmed;
	return null;
}

function clone(address: string, into: string) {
	return new Promise<void>((resolve, reject) =>
		execFile(
			"git",
			[
				"-c",
				"core.hooksPath=/dev/null",
				"-c",
				"core.symlinks=false",
				"-c",
				"protocol.ext.allow=never",
				"clone",
				"--quiet",
				"--depth",
				"1",
				"--no-tags",
				"--",
				address,
				into,
			],
			{
				timeout: CLONE_TIMEOUT_MS,
				env: {
					...process.env,
					GIT_CONFIG_GLOBAL: "/dev/null",
					GIT_CONFIG_NOSYSTEM: "1",
					GIT_TERMINAL_PROMPT: "0",
				},
			},
			(error, _stdout, stderr) =>
				error
					? reject(
							new Error(
								String(stderr || error.message)
									.trim()
									.split("\n")[0],
							),
						)
					: resolve(),
		),
	);
}

export type InstallPreview = {
	readonly token: string;
	readonly folder: string;
	readonly name: string;
	readonly version: string;
	readonly description: string;
	readonly kind: "mod" | "plugin";
	readonly capabilities: readonly string[];
	readonly net: readonly string[];
	readonly slots: readonly string[];
	/** A mod with this id is installed already: installing replaces it (one version back stays). */
	readonly replaces: boolean;
};

export function modsFolder(repo: ModsRepo) {
	const { root, git, locked } = repo;
	const pending = new Map<string, string>();
	const dirtyIn = async (folder: string) =>
		Boolean(
			await git([
				"status",
				"--porcelain=v1",
				"--untracked-files=all",
				"--",
				folder,
			]),
		);
	const commit = async (message: string, folder: string) => {
		await git(["add", "-A", "--", folder]);
		if (!(await git(["diff", "--cached", "--name-only"]))) return null;
		await git(["commit", "--quiet", "-m", message]);
		return git(["rev-parse", "HEAD"]);
	};
	const checked = (folder: string) => {
		if (!FOLDER.test(folder) || RESERVED.has(folder))
			throw new Error("Not a mod.");
		return folder;
	};
	/** The folder's files as they are now, as a commit object, without touching the branch or index. */
	const snapshot = async (folder: string) => {
		const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mods-index-"));
		const index = { GIT_INDEX_FILE: path.join(temp, "index") };
		try {
			const run = (args: string[]) =>
				new Promise<string>((resolve, reject) =>
					execFile(
						"git",
						["-c", "core.hooksPath=/dev/null", ...args],
						{
							cwd: root,
							env: {
								...process.env,
								...index,
								GIT_CONFIG_GLOBAL: "/dev/null",
								GIT_CONFIG_NOSYSTEM: "1",
								GIT_AUTHOR_NAME: "ytimesy mods",
								GIT_AUTHOR_EMAIL: "mods@ytimesy.invalid",
								GIT_COMMITTER_NAME: "ytimesy mods",
								GIT_COMMITTER_EMAIL: "mods@ytimesy.invalid",
							},
						},
						(error, stdout, stderr) =>
							error
								? reject(new Error(String(stderr || error.message)))
								: resolve(String(stdout).trim()),
					),
				);
			await run(["read-tree", "--empty"]);
			await run(["add", "-A", "--", folder]);
			const tree = await run(["write-tree"]);
			return run(["commit-tree", tree, "-m", `Working version of ${folder}`]);
		} finally {
			fs.rmSync(temp, { recursive: true, force: true });
		}
	};

	return {
		/** Every mod and plugin folder, for the page. */
		read(): ModSource[] {
			return readModSources(root);
		},
		/** The mod loaded cleanly: this is now the version a crash goes back to. */
		markGood: (folder: string) =>
			locked(async () => {
				checked(folder);
				if (!fs.existsSync(path.join(root, folder, "mod.json"))) return;
				const good = await snapshot(folder);
				await git(["update-ref", `refs/mods/good/${folder}`, good]);
			}),
		/**
		 * After a crash: the last version that loaded cleanly comes back (as a
		 * new version, so it can be undone). A mod that never loaded cleanly is
		 * turned off instead; its files stay.
		 */
		revertToGood: (folder: string) =>
			locked(async (): Promise<{ action: "reverted" | "none" }> => {
				checked(folder);
				const good = await git([
					"rev-parse",
					"--verify",
					`refs/mods/good/${folder}`,
				]).catch(() => "");
				if (!good) return { action: "none" };
				fs.rmSync(path.join(root, folder), { recursive: true, force: true });
				await git(["checkout", good, "--", folder]);
				await git(["reset", "--quiet", "--", folder]);
				const name = folder;
				await commit(
					`Went back to the last working version of ${name}`,
					folder,
				);
				return { action: "reverted" };
			}),
		/** Back to the mod's first version (as it was added or installed). */
		reset: (folder: string) =>
			locked(async () => {
				checked(folder);
				const added = (
					await git([
						"log",
						"--diff-filter=A",
						"--format=%H",
						"--",
						`${folder}/mod.json`,
					])
				)
					.split("\n")
					.filter(Boolean)
					.at(-1);
				if (!added) throw new Error("No first version of this mod.");
				fs.rmSync(path.join(root, folder), { recursive: true, force: true });
				await git(["checkout", added, "--", folder]);
				await git(["reset", "--quiet", "--", folder]);
				await commit(`Reset ${folder} to its first version`, folder);
			}),
		remove: (folder: string) =>
			locked(async () => {
				checked(folder);
				fs.rmSync(path.join(root, folder), { recursive: true, force: true });
				await commit(`Removed ${folder}`, folder);
			}),
		/** Adds a mod from files (an example from Settings), as one version. */
		add: (
			folder: string,
			files: Readonly<Record<string, string>>,
			label: string,
		) =>
			locked(async () => {
				checked(folder);
				const target = path.join(root, folder);
				fs.rmSync(target, { recursive: true, force: true });
				for (const [relative, text] of Object.entries(files)) {
					const file = path.join(target, relative);
					if (!file.startsWith(`${target}${path.sep}`))
						throw new Error("Not a file of the mod.");
					fs.mkdirSync(path.dirname(file), { recursive: true });
					fs.writeFileSync(file, text);
				}
				await commit(label, folder);
			}),
		/** Fetches a mod from a git address and says what it is and what it can do; installs nothing yet. */
		async previewInstall(address: string): Promise<InstallPreview> {
			const source = installSource(address);
			if (!source)
				throw new Error("Use an https address or a local repository.");
			const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mod-install-"));
			const into = path.join(temp, "repo");
			try {
				await clone(source, into);
				let raw: unknown;
				try {
					raw = JSON.parse(
						fs.readFileSync(path.join(into, "mod.json"), "utf8"),
					);
				} catch {
					throw new Error("This repository has no mod.json at its top.");
				}
				const parsed = parseModManifest(raw);
				if (!parsed.ok) throw new Error(parsed.problems[0] ?? "Not a mod.");
				const manifest = parsed.manifest;
				const token = path.basename(temp);
				pending.set(token, into);
				return {
					token,
					folder: manifest.id,
					name: manifest.name,
					version: manifest.version,
					description: manifest.description,
					kind: manifest.kind,
					capabilities: manifest.kind === "mod" ? manifest.capabilities : [],
					net: manifest.kind === "mod" ? manifest.net : [],
					slots:
						manifest.kind === "mod"
							? manifest.slots.map((slot) => slot.type)
							: [],
					replaces: fs.existsSync(path.join(root, manifest.id, "mod.json")),
				};
			} catch (error) {
				fs.rmSync(temp, { recursive: true, force: true });
				throw error;
			}
		},
		/** The person said yes to what the preview showed. */
		confirmInstall: (token: string) =>
			locked(async () => {
				const from = pending.get(token);
				if (!from) throw new Error("Look at the mod again before installing.");
				pending.delete(token);
				try {
					const manifest = parseModManifest(
						JSON.parse(fs.readFileSync(path.join(from, "mod.json"), "utf8")),
					);
					if (!manifest.ok) throw new Error("Not a mod.");
					const folder = checked(manifest.manifest.id);
					copyMod(from, path.join(root, folder));
					await commit(
						`Installed ${manifest.manifest.name} ${manifest.manifest.version}`,
						folder,
					);
					return { folder };
				} finally {
					fs.rmSync(path.dirname(from), { recursive: true, force: true });
				}
			}),
		cancelInstall(token: string) {
			const from = pending.get(token);
			pending.delete(token);
			if (from) fs.rmSync(path.dirname(from), { recursive: true, force: true });
		},
		dirtyIn,
	};
}

export type ModsFolder = ReturnType<typeof modsFolder>;
