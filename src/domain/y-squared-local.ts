import {
	capabilityModels,
	type DeviceCapabilities,
} from "./local-capabilities";
import type { ThreadModel, ThreadModelChoices } from "./y-squared-models";

/**
 * Y² on a computer (docs/desktop-known-limitations.md, "Y² and local
 * chats"): the project's Super agent placed on one of the person's computers
 * with a local model. It may read every thread of the project, but nothing
 * derived from local-model work may reach a cloud model, so it starts and
 * messages only threads on that same computer, on that computer's models.
 */

/** Where another chat runs, as `chatPlacement` reports it. */
export type ThreadPlace =
	| { readonly place: "cloud" }
	| { readonly place: "device"; readonly deviceId: string | null };

/** What Y² is told when it runs on a computer (added to its list of models). */
export const Y_SQUARED_COMPUTER_NOTE =
	"You run on this computer. Threads you start or message run here too, on this computer's models, each in its own git worktree; a cloud thread cannot be started or messaged from here.";

export const COMPUTER_CLOUD_THREAD_REFUSAL =
	"Not done: you run on the person's computer, so you cannot send to a cloud thread (what it would carry comes from local work). Read it, or start a new thread here.";

/** The model choices a computer-placed Y² has: the computer's own models, nothing else. */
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
 * Why a computer-placed Y² may not send to this thread; null when it may. A
 * cloud-placed Y² (no `computer`) is never refused here: its own rule (local
 * threads are metadata only) is unchanged.
 */
export function computerThreadRefusal(
	/** The computer Y² runs on; null for a cloud-placed Y². */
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
