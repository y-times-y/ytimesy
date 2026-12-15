import { sameRepository } from "./chat-place-toggle";
import {
	capabilityModels,
	type DeviceCapabilities,
} from "./local-capabilities";
import { localProviderLabel } from "./local-route";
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

/**
 * What the computer knows about its logins beyond the models it offers: why a
 * provider is missing from the list. Only states, never a credential.
 */
export type ComputerLogins = {
	/** The Claude Code CLI: not installed, signed in, signed out, or not asked yet. */
	readonly claudeCode?: "missing" | "signed-in" | "signed-out" | "unknown";
	/** A Codex CLI login (~/.codex) was found but could not be taken into use: expired or unreadable. */
	readonly codexCliUnusable?: boolean;
};

/**
 * Why the computer offers no model, in words the person can act on. Never a
 * bare "no model": it names the login that is missing, signed out or expired.
 */
export function computerNoModelReason(
	caps: DeviceCapabilities | null,
	logins: ComputerLogins = {},
): string {
	if (!caps)
		return "This computer has not reported its models yet: the ytimesy app on it is closed or still starting. Tell the person to open the app there; no thread can run until it reports.";
	const reasons: string[] = [];
	if (logins.claudeCode === "signed-out")
		reasons.push(
			"Claude Code on this computer is signed out: run `claude` in a terminal and sign in again (or /login inside it)",
		);
	if (logins.codexCliUnusable)
		reasons.push(
			"the ChatGPT login of the Codex CLI on this computer is not in use: it has expired or cannot be read (run `codex login` again), or it was turned off in Settings > This computer",
		);
	if (reasons.length)
		return `No thread can run on this computer now: ${reasons.join("; ")}.`;
	return "There is no model login on this computer: no Claude Code sign-in, no ChatGPT (Codex) sign-in and no API key. Tell the person to sign in to Claude Code or Codex, or add a key, in Settings > This computer.";
}

/** The model choices a computer's Y² has: the computer's own models, nothing else. */
export function computerThreadChoices(
	caps: DeviceCapabilities | null,
	enabled: boolean,
	logins?: ComputerLogins,
): ThreadModelChoices {
	const models: ThreadModel[] = caps
		? capabilityModels(caps).map((model) => ({
				id: model.id,
				label: model.label,
				harness: "api",
				route: `${localProviderLabel(model.provider)} on this computer`,
				tier: null,
				reasoning: model.reasoning?.levels.map((level) => level.id) ?? [],
				speeds: [],
				usable: true,
			}))
		: [];
	return {
		enabled,
		failover: false,
		models,
		...(models.length
			? {}
			: { noneReason: computerNoModelReason(caps, logins) }),
	};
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
	},
): string | null {
	if (!caps) return null;
	const offered = caps.folders.find(
		(folder) => folder.path === input.threadFolder,
	);
	if (offered) return offered.path;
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
