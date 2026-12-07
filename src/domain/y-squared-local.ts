import { sameRepository } from "./chat-place-toggle";
import { folderProjectName } from "./folder-project";
import {
	capabilityModels,
	type DeviceCapabilities,
} from "./local-capabilities";
import type { ThreadModel, ThreadModelChoices } from "./y-squared-models";

/**
 * A computer's Y² (docs/desktop-known-limitations.md, "Y² and local chats"):
 * one per paired computer that runs threads of the project, separate from the
 * project's cloud Y². It runs a local model on that computer, reads and
 * manages that computer's threads only, and never sends to a cloud thread,
 * because nothing derived from local-model work may reach a cloud model.
 */

/** Where another chat runs, as `chatPlacement` reports it. */
export type ThreadPlace =
	| { readonly place: "cloud" }
	| { readonly place: "device"; readonly deviceId: string | null };

/** What a computer's Y² is told (added to its list of models). */
export const Y_SQUARED_COMPUTER_NOTE =
	"You run on this computer and manage only the threads on it. Threads you start or message run here too, on this computer's models, each in its own git worktree. Cloud threads are another Super agent's; you cannot see, start or message them.";

export const COMPUTER_CLOUD_THREAD_REFUSAL =
	"Not done: you run on the person's computer, so you cannot send to a cloud thread (what it would carry comes from local work). Read it, or start a new thread here.";

/** The model choices a computer's Y² has: the computer's own models, nothing else. */
export function computerThreadChoices(
	caps: DeviceCapabilities | null,
	enabled: boolean,
): ThreadModelChoices {
	const models: ThreadModel[] = caps
		? capabilityModels(caps).map((model) => ({
				id: model.id,
				label: model.label,
				harness: "api",
				route: "This computer",
				tier: null,
				reasoning: model.reasoning?.levels.map((level) => level.id) ?? [],
				speeds: [],
				usable: true,
			}))
		: [];
	return { enabled, failover: false, models };
}

/**
 * Why a computer's Y² may not send to this thread; null when it may. The
 * cloud Y² (no `computer`) is never refused here: its own rule (local threads
 * are metadata only) is unchanged.
 */
export function computerThreadRefusal(
	/** The computer Y² runs on; null for the cloud Y². */
	computerDeviceId: string | null,
	thread: ThreadPlace | null,
): string | null {
	if (computerDeviceId === null) return null;
	if (!thread || thread.place !== "device")
		return COMPUTER_CLOUD_THREAD_REFUSAL;
	if (thread.deviceId !== computerDeviceId)
		return "Not done: that thread runs on another computer. Y² sends only to threads on its own computer.";
	return null;
}

/**
 * The model a new computer's Y² starts on: the one last used on that computer
 * if it still offers it, else the first it offers. Null without a model.
 */
export function defaultComputerModel(
	caps: DeviceCapabilities | null,
	lastUsed: string | null,
): string | null {
	if (!caps) return null;
	const models = capabilityModels(caps);
	return (
		models.find((model) => model.id === lastUsed)?.id ?? models[0]?.id ?? null
	);
}

/**
 * The folder a new computer's Y² works from: the project's newest thread's
 * folder there if the computer still offers it, else the offered folder whose
 * repository is one of the project's. Never an unrelated folder; null then.
 */
export function defaultComputerFolder(
	caps: DeviceCapabilities | null,
	input: {
		readonly threadFolder: string | null;
		/** The project's repositories, `owner/name`. */
		readonly repositories: readonly string[];
		/** A folder project's name: the one offered folder with that name is its folder. */
		readonly folderName?: string | null;
	},
): string | null {
	if (!caps) return null;
	const offered = caps.folders.find(
		(folder) => folder.path === input.threadFolder,
	);
	if (offered) return offered.path;
	if (input.folderName) {
		const named = caps.folders.filter(
			(folder) => folderProjectName(folder.path) === input.folderName,
		);
		return named.length === 1 ? (named[0]?.path ?? null) : null;
	}
	return (
		caps.folders.find(
			(folder) =>
				folder.repo &&
				input.repositories.some((repo) =>
					sameRepository(folder.repo as string, repo),
				),
		)?.path ?? null
	);
}
