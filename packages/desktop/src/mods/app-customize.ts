import fs from "node:fs";
import path from "node:path";
import {
	APP_CUSTOMIZE_DESCRIPTION,
	APP_CUSTOMIZE_INPUT_SCHEMA,
	APP_CUSTOMIZE_TOOL,
	type AppFileTarget,
	appCustomizeProblems,
	appCustomizeTarget,
} from "../../../../src/domain/app-customize.ts";
import type { PluginToolOffer } from "../local/runner-worker.ts";
import { insideRepo, type ModsRepo } from "./mods-repo.ts";

/**
 * app_customize for every chat on this computer (src/domain/app-customize.ts):
 * typed reads and writes in the mods folder, run here in the main process.
 * The folder's watcher shows a change at once, the turn's checkpoint makes
 * it one version (turnCheckpointLabel), and a mod that crashes goes back to
 * its last working version (mods-folder.ts), as for the Customize chat.
 */
export const APP_CUSTOMIZE_OFFER: PluginToolOffer = {
	name: APP_CUSTOMIZE_TOOL,
	description: APP_CUSTOMIZE_DESCRIPTION,
	inputSchema: APP_CUSTOMIZE_INPUT_SCHEMA as unknown as Record<string, unknown>,
	builtIn: true,
};

const MAX_LISTED = 200;
const HIDDEN = new Set([".git", ".agents", "AGENTS.md", "node_modules"]);

const object = (value: unknown) =>
	(value && typeof value === "object" ? value : {}) as Record<string, unknown>;

export function createAppCustomize(input: {
	readonly repo: ModsRepo;
	/** The customization guide (the Customize chat's skill), read on "guide". */
	readonly guide: () => string;
	readonly safeMode: () => boolean;
	/** A change was written: the page reloads its customizations. */
	readonly onChanged: () => void;
	/**
	 * Full-access plugins: a chat may write a plugin that is not allowed yet.
	 * Changing one the person allowed takes the allowance back first, so the
	 * changed code never runs with full access until they allow it again.
	 * Absent (no plugins here): a plugin folder is refused.
	 */
	readonly plugins?: {
		trusted(folder: string): boolean;
		revoke(folder: string): void;
		/** The approval card for a plugin: resolves when the person answered (or it was approved already). */
		approve(folder: string): Promise<{
			readonly status: "approved" | "declined" | "failed";
			readonly note: string;
		}>;
	};
}) {
	const { repo } = input;
	const root = repo.root;

	/** The absolute file of a target, refusing any link on the way (none may lead out). */
	const fileOf = (target: AppFileTarget) => {
		const relative = insideRepo(root, target.path);
		let at = root;
		for (const part of relative.split("/")) {
			at = path.join(at, part);
			try {
				if (fs.lstatSync(at).isSymbolicLink())
					throw new Error(`${target.path} goes through a link: refused.`);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") break;
				throw error;
			}
		}
		return path.join(root, relative);
	};

	const isPlugin = (folder: string) => {
		try {
			const manifest = JSON.parse(
				fs.readFileSync(path.join(root, folder, "mod.json"), "utf8"),
			) as { kind?: unknown };
			return manifest?.kind === "plugin";
		} catch {
			return false;
		}
	};

	const target = (raw: unknown) => {
		const found = appCustomizeTarget(raw);
		if ("error" in found) throw new Error(found.error);
		if (found.kind !== "style" && isPlugin(found.folder)) {
			if (!input.plugins)
				throw new Error(
					`${found.folder} is a full-access plugin: plugins are not available here.`,
				);
			if (input.plugins.trusted(found.folder))
				input.plugins.revoke(found.folder);
		}
		return found;
	};

	const list = () => {
		const files: string[] = [];
		const walk = (dir: string, prefix: string) => {
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				if (files.length >= MAX_LISTED) return;
				if (HIDDEN.has(entry.name) || entry.name.startsWith(".")) continue;
				const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
				if (entry.isDirectory()) walk(path.join(dir, entry.name), relative);
				else if (entry.isFile())
					files.push(
						`${relative} (${fs.statSync(path.join(dir, entry.name)).size} bytes)`,
					);
			}
		};
		try {
			walk(root, "");
		} catch {
			// unreadable: what was listed stays
		}
		return files.length ? files.join("\n") : "No styles or mods yet.";
	};

	const changed = async (action: "write" | "delete", where: string) => {
		const before = await repo.git(["rev-parse", "HEAD"]).catch(() => null);
		input.onChanged();
		const safeMode = input.safeMode();
		return JSON.stringify({
			changed: true,
			action,
			path: where,
			before,
			safeMode,
			note: safeMode
				? "Saved, but safe mode is on: it shows once the user turns safe mode off in Settings, Mods."
				: "Saved: it shows in the app now. The user can undo it from the chat or Settings, Mods.",
		});
	};

	return async function run(raw: unknown): Promise<string> {
		const call = object(raw);
		switch (call.action) {
			case "guide":
				return `${input.guide()}\n\n## Files there now\n\n${list()}`;
			case "list":
				return list();
			case "read": {
				const file = fileOf(target(call.path));
				if (!fs.existsSync(file) || !fs.statSync(file).isFile())
					throw new Error(`No file at ${String(call.path)}.`);
				return fs.readFileSync(file, "utf8");
			}
			case "write": {
				const found = target(call.path);
				if (typeof call.content !== "string")
					throw new Error("write needs content: the file's whole text.");
				const problems = appCustomizeProblems(found, call.content);
				if (problems.length) throw new Error(problems.join(" "));
				const content = call.content;
				await repo.locked(async () => {
					const file = fileOf(found);
					fs.mkdirSync(path.dirname(file), { recursive: true });
					fs.writeFileSync(file, content);
				});
				return changed("write", found.path);
			}
			case "delete": {
				const found = target(call.path);
				await repo.locked(async () => {
					const file = fileOf(found);
					if (!fs.existsSync(file))
						throw new Error(
							`No ${found.kind === "folder" ? "mod" : "file"} at ${found.path}.`,
						);
					fs.rmSync(file, { recursive: true, force: true });
				});
				return changed("delete", found.path);
			}
			case "approve_plugin": {
				const found = appCustomizeTarget(call.path);
				if ("error" in found || found.kind !== "folder")
					throw new Error(
						'approve_plugin needs the plugin\'s folder, for example "pr-checks".',
					);
				if (!input.plugins || !isPlugin(found.folder))
					throw new Error(`${found.folder} is not a full-access plugin here.`);
				return JSON.stringify(await input.plugins.approve(found.folder));
			}
			default:
				throw new Error(
					'action is one of "guide", "list", "read", "write", "delete" or "approve_plugin".',
				);
		}
	};
}
