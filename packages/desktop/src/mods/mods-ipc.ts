import fs from "node:fs";
import path from "node:path";
import type { IpcMainInvokeEvent } from "electron";
import type {
	ModsSnapshot,
	SafeModeReason,
	SafeModeState,
} from "../../../../src/domain/mods-bridge.ts";
import { modsGuideFiles } from "../../../../src/domain/mods-guide.ts";
import { CHANNELS } from "../channels.ts";
import { type ModsRepo, modsDirectory, openModsRepo } from "./mods-repo.ts";
import {
	readSavedSafeMode,
	safeModeAtLaunch,
	saveSafeMode,
} from "./safe-mode.ts";

/** Saves land in bursts (an editor, an agent writing several files): one reload per burst. */
const RELOAD_DEBOUNCE_MS = 150;
const LABEL_MAX = 80;

type Ipc = {
	handle(
		channel: string,
		run: (event: IpcMainInvokeEvent, value: unknown) => unknown,
	): void;
};

const object = (value: unknown) =>
	(value && typeof value === "object" ? value : {}) as Record<string, unknown>;

/** "After: <the person's request>" from a settled turn's items (its first user message). */
export function turnCheckpointLabel(items: readonly unknown[]) {
	const asked = items
		.map(object)
		.find(
			(item) => item.kind === "userMessage" && typeof item.text === "string",
		);
	const text = String(asked?.text ?? "")
		.replace(/\s+/g, " ")
		.trim();
	if (!text) return "After an agent turn";
	return `After: ${text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX - 1)}…` : text}`;
}

/**
 * The customizations service of the main process: the mods folder (a git
 * repo), its watcher (hot reload), safe mode, and the page's IPC. Every
 * handler checks the sender is the app's own page first.
 */
export async function startMods(input: {
	readonly ipc: Ipc;
	readonly fromApp: (event: IpcMainInvokeEvent) => void;
	readonly userData: string;
	readonly argv: readonly string[];
	/** Sends to the app's own page(s) only. */
	readonly sendToApp: (channel: string, value: unknown) => void;
	/** Makes the mods folder a local-chat project folder (the local host; null before it started). */
	readonly allowModsFolder: () => string | null;
	/** Safe mode or the count changed (the menu shows both). */
	readonly onChanged?: () => void;
}) {
	const root = modsDirectory(input.userData);
	const stateFile = path.join(input.userData, "mods-state.json");
	const repo: ModsRepo = await openModsRepo(root, modsGuideFiles());
	let safeMode: SafeModeState = safeModeAtLaunch(
		input.argv,
		readSavedSafeMode(stateFile),
	);

	const snapshot = (): ModsSnapshot => ({
		folder: root,
		safeMode,
		styles: repo.readStyles(),
	});
	const push = () => {
		input.sendToApp(CHANNELS.modsChanged, snapshot());
		input.onChanged?.();
	};

	let timer: NodeJS.Timeout | undefined;
	let watcher: fs.FSWatcher | undefined;
	try {
		watcher = fs.watch(root, { recursive: true }, (_event, file) => {
			const name = String(file ?? "");
			if (name === ".git" || name.startsWith(`.git${path.sep}`)) return;
			clearTimeout(timer);
			timer = setTimeout(push, RELOAD_DEBOUNCE_MS);
		});
		watcher.on("error", () => undefined);
	} catch {
		// No recursive watch on this system: changes show on the next read.
	}

	const setSafeMode = (on: boolean, reason: SafeModeReason) => {
		safeMode = on ? { on: true, reason } : { on: false, reason: null };
		saveSafeMode(stateFile, on ? reason : null);
		push();
		return safeMode;
	};

	const { ipc, fromApp } = input;
	const handle = (
		channel: string,
		run: (value: Record<string, unknown>) => unknown,
	) =>
		ipc.handle(channel, (event, value) => {
			fromApp(event);
			return run(object(value));
		});
	handle(CHANNELS.modsRead, () => snapshot());
	handle(CHANNELS.modsPrepareCustomize, () => {
		const folder = input.allowModsFolder();
		if (!folder)
			throw new Error("Local chats are not ready on this computer yet.");
		return { folder };
	});
	handle(CHANNELS.modsUndo, async () => {
		const result = await repo.undo();
		push();
		return result;
	});
	handle(CHANNELS.modsHistory, ({ path: relative }) =>
		repo.history(
			typeof relative === "string" && relative ? relative : undefined,
		),
	);
	handle(CHANNELS.modsRestore, async ({ path: relative, hash }) => {
		if (typeof relative !== "string" || typeof hash !== "string")
			throw new Error("Pick a version to restore.");
		await repo.restore(relative, hash);
		push();
	});
	handle(CHANNELS.modsSetSafeMode, ({ on }) =>
		setSafeMode(on === true, "settings"),
	);

	return {
		repo,
		snapshot,
		safeMode: () => safeMode,
		setSafeMode,
		/** How many customizations would apply now (styles; mods add to it). */
		count: () => repo.readStyles().length,
		/** One version per agent turn: what the turn left in the folder, under the person's request. */
		checkpointAfterTurn: async (items: readonly unknown[]) => {
			const made = await repo
				.checkpoint(turnCheckpointLabel(items))
				.catch(() => null);
			if (made?.committed) push();
		},
		stop: () => {
			clearTimeout(timer);
			watcher?.close();
		},
	};
}

export type ModsService = Awaited<ReturnType<typeof startMods>>;
