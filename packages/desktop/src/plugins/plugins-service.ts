import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseModManifest } from "../../../../src/domain/mod-manifest.ts";
import type { ModSource } from "../../../../src/domain/mod-registry.ts";
import type { PluginView } from "../../../../src/domain/mods-bridge.ts";
import type { PluginHost } from "./plugin-host.ts";
import type { PluginHookName } from "./plugin-protocol.ts";

/**
 * Which full-access plugins run. Off by default: nothing runs until the
 * person turns on "Allow full-access plugins" in Settings AND allows each
 * plugin after a prompt that says what full access means. Safe mode stops
 * them all; a plugin turned off, or one written for a newer plugin API, does
 * not start. A plugin's process starts again when its files change.
 */

type Saved = { readonly allowed: boolean; readonly trusted: readonly string[] };

export function readPluginTrust(file: string): Saved {
	try {
		const value = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Saved>;
		return {
			allowed: value.allowed === true,
			trusted: Array.isArray(value.trusted)
				? value.trusted.filter(
						(item): item is string => typeof item === "string",
					)
				: [],
		};
	} catch {
		return { allowed: false, trusted: [] };
	}
}

type Plugin = {
	readonly folder: string;
	readonly name: string;
	readonly version: string;
	readonly description: string;
	/** The Node file, or why it cannot run. */
	readonly file: string | null;
	readonly problem: string | null;
	readonly signature: string;
};

function pluginsIn(root: string, sources: readonly ModSource[]): Plugin[] {
	return sources.flatMap((source) => {
		let raw: unknown;
		try {
			raw = JSON.parse(source.files["mod.json"] ?? "");
		} catch {
			return [];
		}
		if ((raw as { kind?: unknown })?.kind !== "plugin") return [];
		const parsed = parseModManifest(raw);
		const signature = createHash("sha256")
			.update(JSON.stringify(source.files))
			.digest("hex");
		if (!parsed.ok || parsed.manifest.kind !== "plugin")
			return [
				{
					folder: source.folder,
					name: (raw as { name?: string }).name ?? source.folder,
					version: String((raw as { version?: unknown }).version ?? ""),
					description: "",
					file: null,
					problem: parsed.ok
						? "Not a plugin."
						: (parsed.problems[0] ?? "Not a plugin."),
					signature,
				},
			];
		const file = path.join(root, source.folder, parsed.manifest.node);
		return [
			{
				folder: source.folder,
				name: parsed.manifest.name,
				version: parsed.manifest.version,
				description: parsed.manifest.description,
				file: fs.existsSync(file) ? file : null,
				problem: fs.existsSync(file)
					? null
					: `${parsed.manifest.node} is missing`,
				signature,
			},
		];
	});
}

export function createPluginsService(input: {
	readonly root: string;
	readonly stateFile: string;
	readonly host: PluginHost;
	readonly sources: () => readonly ModSource[];
	readonly safeMode: () => boolean;
	readonly off: () => ReadonlySet<string>;
	/** The running plugins' tools changed: offer them to this computer's chats. */
	readonly onTools: (tools: ReturnType<PluginHost["tools"]>) => void;
}) {
	let saved = readPluginTrust(input.stateFile);
	const started = new Map<string, string>();
	const save = () => {
		fs.mkdirSync(path.dirname(input.stateFile), { recursive: true });
		fs.writeFileSync(input.stateFile, JSON.stringify(saved));
	};
	const current = () => pluginsIn(input.root, input.sources());
	const mayRun = (plugin: Plugin) =>
		saved.allowed &&
		!input.safeMode() &&
		saved.trusted.includes(plugin.folder) &&
		!input.off().has(plugin.folder) &&
		plugin.file !== null;

	let syncing = Promise.resolve();
	/** Starts what may run (again when its files changed) and stops the rest. */
	const sync = () => {
		syncing = syncing.then(async () => {
			const plugins = current();
			for (const folder of [...started.keys()])
				if (
					!plugins.some((plugin) => plugin.folder === folder && mayRun(plugin))
				) {
					input.host.stop(folder);
					started.delete(folder);
				}
			for (const plugin of plugins) {
				if (!mayRun(plugin) || started.get(plugin.folder) === plugin.signature)
					continue;
				started.set(plugin.folder, plugin.signature);
				await input.host.start(plugin.folder, plugin.file as string);
			}
			input.onTools(input.host.tools());
		});
		return syncing;
	};

	return {
		sync,
		allowed: () => saved.allowed,
		isTrusted: (folder: string) => saved.trusted.includes(folder),
		setAllowed(on: boolean) {
			saved = { ...saved, allowed: on };
			save();
			return sync();
		},
		/** The person allowed (or took back) full access for this plugin. */
		trust(folder: string, on: boolean) {
			const trusted = saved.trusted.filter((item) => item !== folder);
			saved = { ...saved, trusted: on ? [...trusted, folder] : trusted };
			save();
			return sync();
		},
		/** A plugin replaced from elsewhere (an install) must be allowed again. */
		forget(folder: string) {
			return this.trust(folder, false);
		},
		views(): PluginView[] {
			return current().map((plugin) => {
				const state = input.host.state(plugin.folder);
				return {
					folder: plugin.folder,
					name: plugin.name,
					version: plugin.version,
					description: plugin.description,
					trusted: saved.trusted.includes(plugin.folder),
					state: plugin.problem
						? "failed"
						: !saved.allowed || !saved.trusted.includes(plugin.folder)
							? "blocked"
							: input.safeMode() || input.off().has(plugin.folder)
								? "off"
								: state.state === "stopped"
									? "starting"
									: state.state,
					message:
						plugin.problem ?? (state.state === "failed" ? state.message : null),
					tools:
						state.state === "running"
							? state.tools.map((tool) => tool.name)
							: [],
				};
			});
		},
		call: (name: string, toolInput: unknown, cwd: string | null) =>
			input.host.call(name, toolInput, cwd),
		dataCall: (folder: string, name: string, args: unknown) =>
			input.host.dataCall(folder, name, args),
		hook: (event: PluginHookName, data: unknown) =>
			input.host.hook(event, data),
		stop: () => input.host.stopAll(),
	};
}

export type PluginsService = ReturnType<typeof createPluginsService>;
