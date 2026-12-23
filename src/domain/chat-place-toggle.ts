import { isOpaqueFolderId } from "./content-home";
import type { ListedComputer } from "./local-capabilities";
import { isLocalProjectId } from "./local-chat-reads";

/**
 * The folder a chat on this computer works in. The server holds an opaque id
 * made from the picked folder's exact spelling, so once the folder is no longer
 * picked (or is picked under another spelling) the id resolves to nothing; the
 * app's own store still has the path the chat recorded, and that is used. It
 * only names the chat's folder: allowing it is the app's decision.
 */
export function realChatFolder(resolved: string, recorded: string | undefined) {
	if (!isOpaqueFolderId(resolved)) return resolved;
	return recorded ?? resolved;
}

/**
 * The strip above an open chat's composer: a two-option toggle between
 * "This computer" and "Cloud" (docs/local-execution.md). The active place is
 * shown; the other option is the action. A disabled option carries the
 * reason, shown as its tooltip.
 */
export type PlaceTarget = {
	readonly deviceId: string;
	readonly deviceName: string;
	readonly folder: string;
	readonly folderName: string;
	/** The computer this window's app runs on. */
	readonly here: boolean;
};

/** A folder of this computer, as its own app lists it. */
export type HereFolder = {
	readonly path: string;
	readonly name: string;
	/** `owner/name` its GitHub remote points at. */
	readonly repo?: string | undefined;
};

export type ChatPlaceView =
	| { readonly show: false }
	| {
			readonly show: true;
			readonly active: "device" | "cloud";
			/** The "This computer" option; `targets` is where a cloud chat can go. */
			readonly device: {
				readonly disabled?: string;
				readonly hint?: string;
				readonly targets: readonly PlaceTarget[];
			};
			/** `hint`: what choosing Cloud will do when that is not the plain move (shown as its tooltip). */
			readonly cloud: { readonly disabled?: string; readonly hint?: string };
	  };

export type ChatPlacementRead =
	| { readonly place: "cloud" }
	| {
			readonly place: "device";
			readonly deviceId: string | null;
			readonly folder: string | null;
			/** It lives only on this computer: the server has no record of it. */
			readonly localOnly?: true;
	  };

/**
 * A browser's chat that a computer's own list named (a local-only user): it
 * runs on that computer and the server has no record of it, so its place is
 * that computer, whatever the server's row (a placeholder) or its absence says.
 */
export function computerChatPlacement(
	placement: ChatPlacementRead,
	deviceId: string | null,
): ChatPlacementRead {
	if (!deviceId) return placement;
	return { place: "device", deviceId, folder: null, localOnly: true };
}

/** What this computer's store says of a chat, as far as its place goes. */
export type HeldChat = {
	readonly folder?: string | undefined;
	readonly projectId?: string | undefined;
	/** A local-only turn ran it: no chat row on the server, whatever project it is noted under. */
	readonly localOnly?: boolean | undefined;
	/** The chat moved to the cloud: this computer's copy is a snapshot, the server's row is the place. */
	readonly movedToCloud?: boolean | undefined;
};

/**
 * Whether this computer's store holds the chat as one that runs here: under a
 * folder, not moved to the cloud, and the server has no row of it: no project
 * (an imported session, a chat made here), a project of this computer (the
 * store lists an imported session under its folder's project in local-only
 * mode, with no other flag), or run by a local-only turn. The sidebar's
 * computer rows (local-thread-list.ts, `withLocalChats`) and the composer's
 * place (`chatRunsHere`) both follow this, so they cannot disagree.
 */
export function heldRunsHere(
	entry: HeldChat | undefined,
): entry is HeldChat & { readonly folder: string } {
	if (!entry?.folder || entry.movedToCloud) return false;
	return (
		!entry.projectId ||
		isLocalProjectId(entry.projectId) ||
		entry.localOnly === true
	);
}

/**
 * This computer's id for a chat that runs here: its pairing, or while it is
 * not paired (yet, or again) the id it was last paired as. Null in a browser
 * and before the app answers.
 */
export function hereDeviceOf(
	state:
		| {
				readonly paired: boolean;
				readonly deviceId: string | null;
				readonly lastDeviceId?: string | null | undefined;
		  }
		| null
		| undefined,
): string | null {
	if (!state) return null;
	if (state.paired && state.deviceId) return state.deviceId;
	return state.deviceId ?? state.lastDeviceId ?? null;
}

/**
 * Where a chat runs, given the server's answer and this computer's store. A
 * chat the store holds as running here (`heldRunsHere`) has no row on the
 * server, so the server's answer is its default (Cloud): it runs on this
 * computer, in its folder, paired or not. A chat this computer's store marks
 * moved to the cloud is not here any more, whatever an answer kept from before
 * the move says. Every other chat is where the server says.
 */
export function chatRunsHere(
	placement: ChatPlacementRead,
	entry: HeldChat | undefined,
	hereDeviceId: string | null,
): ChatPlacementRead {
	if (placement.place !== "cloud") {
		const keptFromHere =
			placement.localOnly === true ||
			(hereDeviceId !== null && placement.deviceId === hereDeviceId);
		if (entry?.movedToCloud && keptFromHere) return { place: "cloud" };
		// Back from the cloud: the server never learns the folder, the app has it.
		if (
			placement.localOnly &&
			!placement.folder &&
			placement.deviceId === hereDeviceId &&
			heldRunsHere(entry)
		)
			return { ...placement, folder: entry.folder };
		return placement;
	}
	if (!heldRunsHere(entry)) return placement;
	return {
		place: "device",
		deviceId: hereDeviceId,
		folder: entry.folder,
		localOnly: true,
	};
}

/**
 * Where a local-only chat's first message goes: this computer, in its folder.
 * Null for any other chat (it is sent as it is). The message makes the chat's
 * record on the server (content stays here), so from then on it is a regular
 * chat on this computer.
 */
export function localOnlySendPlace(
	placement: ChatPlacementRead,
): { readonly deviceId: string; readonly folder: string } | null {
	if (placement.place !== "device" || !placement.localOnly) return null;
	if (!placement.deviceId || !placement.folder) return null;
	return { deviceId: placement.deviceId, folder: placement.folder };
}

const TURN_RUNNING = "A turn is running. Wait for it to finish.";
/** Said before the move: nothing of the chat is deleted in the cloud (moved-to-computer-sql.ts). */
const COPY_STAYS =
	"Move this chat to this computer. A copy stays in the cloud.";
const LOOKING = "Looking for this project's folder.";
const NO_WAY_BACK = "This chat cannot move back to a computer yet.";
const NO_REPOSITORY = "This project has no GitHub repository.";
const NO_REPOSITORY_HINT =
	"No GitHub repository yet. The agent will propose a new private repository (and set up git if needed); nothing is sent until you say yes.";

/** The repository as `owner/name`, compared without case. */
export function sameRepository(a: string, b: string) {
	return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function chatPlaceToggleView(input: {
	/** The server's answer; undefined until it arrives. */
	readonly serverEnabled: boolean | undefined;
	/** Where the chat runs; null until read. */
	readonly place: "cloud" | "device" | null;
	/** A turn is running or queued. */
	readonly busy: boolean;
	/** The chat's project repository, `owner/name`; null when it has none. */
	readonly repository: string | null;
	readonly devices: readonly ListedComputer[];
	/** The person's chats stay on their computer: the server lists none of its folders, so none can be a target. */
	readonly localOnly?: boolean | undefined;
	/**
	 * This computer's folders from the app itself, for a person whose chats stay
	 * on their computer; absent in a browser and in an app that cannot take a
	 * chat back; null while the app is asked. They never go to the server.
	 */
	readonly hereFolders?: readonly HereFolder[] | null | undefined;
	/** This window's computer; null in a browser. */
	readonly hereDeviceId: string | null;
	/** The computer a chat on a computer runs on. */
	readonly chatDeviceId: string | null;
	/** The desktop app's bridge exists in this window (it pushes with the user's git). */
	readonly canPushFromHere: boolean;
}): ChatPlaceView {
	if (input.serverEnabled !== true || input.place === null)
		return { show: false };
	if (input.place === "cloud" && input.devices.length === 0)
		return { show: false };
	const nameOf = (id: string | null) =>
		input.devices.find((device) => device.id === id)?.name ?? "that computer";
	if (input.place === "device") {
		const onThisWindow =
			input.canPushFromHere &&
			input.chatDeviceId !== null &&
			input.chatDeviceId === input.hereDeviceId;
		// No repository is not a refusal: the agent plans first, proposes a new
		// private repository (and git, if the folder has none) and the person
		// answers in the chat, so the two can work it out together.
		const cloudDisabled = input.busy
			? TURN_RUNNING
			: !onThisWindow
				? `Open ytimesy on ${nameOf(input.chatDeviceId)} to move this chat to the cloud.`
				: undefined;
		return {
			show: true,
			active: "device",
			device: { targets: [] },
			cloud: cloudDisabled
				? { disabled: cloudDisabled }
				: input.repository
					? {}
					: { hint: NO_REPOSITORY_HINT },
		};
	}
	const own = input.localOnly && input.hereDeviceId ? input.hereFolders : null;
	// The app is open in this window, whatever the server last heard of it.
	const devices = own
		? input.devices.map((device) =>
				device.id === input.hereDeviceId
					? {
							...device,
							online: true,
							capabilities: {
								providers: [],
								...device.capabilities,
								folders: own,
							},
						}
					: device,
			)
		: input.devices;
	const online = devices.filter((device) => device.online);
	const repository = input.repository;
	const targets = repository
		? online.flatMap((device) =>
				(device.capabilities?.folders ?? [])
					.filter(
						(folder) =>
							folder.repo !== undefined &&
							sameRepository(folder.repo, repository),
					)
					.map(
						(folder): PlaceTarget => ({
							deviceId: device.id,
							deviceName: device.name,
							folder: folder.path,
							folderName: folder.name,
							here: device.id === input.hereDeviceId,
						}),
					),
			)
		: [];
	const noWayBack = input.localOnly && !own && targets.length === 0;
	const looking =
		noWayBack && input.hereDeviceId !== null && input.hereFolders === null;
	const disabled = noWayBack
		? looking
			? LOOKING
			: NO_WAY_BACK
		: input.busy
			? TURN_RUNNING
			: !repository
				? NO_REPOSITORY
				: online.length === 0
					? "No computer is online."
					: targets.length === 0
						? "Add this project's folder on this computer."
						: undefined;
	return {
		show: true,
		active: "cloud",
		device: {
			...(disabled ? { disabled } : own ? { hint: COPY_STAYS } : {}),
			targets,
		},
		cloud: {},
	};
}
