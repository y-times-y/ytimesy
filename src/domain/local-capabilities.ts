/**
 * What a paired computer offers (docs/local-execution.md): the providers it
 * has a login for, a plan's model catalog, and the folders its owner allowed.
 * The desktop app reports it with its heartbeat; the web composer lists it so
 * a chat can start on that computer from any browser, and the server checks a
 * new chat's folder and model against it. It carries no secret: provider ids,
 * model ids and folder paths only.
 */
import { z } from "zod";
import {
	LOCAL_PROVIDERS,
	type LocalModelOption,
	type LocalPlanModel,
	type LocalProvider,
	localModelOptions,
	parseLocalRouteId,
} from "./local-route";

const provider = z.enum(LOCAL_PROVIDERS);

export const deviceCapabilitiesSchema = z
	.object({
		providers: z.array(provider).max(16),
		/** Logins found on the computer but not yet in use (provider ids only). */
		detected: z.array(provider).max(16).optional(),
		planModels: z
			.partialRecord(
				provider,
				z
					.array(
						z.object({
							id: z.string().max(200),
							label: z.string().max(200),
							fast: z.boolean().optional(),
							contextWindow: z.number().int().positive().optional(),
						}),
					)
					.max(100),
			)
			.optional(),
		folders: z
			.array(
				z.object({
					name: z.string().min(1).max(200),
					path: z.string().min(1).max(1024),
					/** The GitHub repository its remote points at, `owner/name`. */
					repo: z.string().min(1).max(200).optional(),
				}),
			)
			.max(100)
			// Absent in a local-only user's stored report (nothing about a computer's folders is kept): none.
			.default([]),
	})
	.strict();

/**
 * The report as the server stores it: for a local-only user no `folders` key
 * at all (the computer reports none, and an older reader still gets an empty
 * list from the schema's default). Everyone else's report is kept as it was.
 */
export function storedCapabilities(
	capabilities: DeviceCapabilities,
	localOnly: boolean,
): DeviceCapabilities | Omit<DeviceCapabilities, "folders"> {
	if (!localOnly) return capabilities;
	const { folders: _folders, ...rest } = capabilities;
	return rest;
}

export type DeviceCapabilities = z.infer<typeof deviceCapabilitiesSchema>;

export function parseDeviceCapabilities(value: unknown) {
	const parsed = deviceCapabilitiesSchema.safeParse(value);
	return parsed.success ? parsed.data : null;
}

/** The last part of a folder path (either separator). */
function folderLabel(folder: string) {
	return (
		folder
			.split(/[\\/]+/)
			.filter(Boolean)
			.at(-1) ?? folder
	);
}

/** What this computer reports, from its own state (only the fields below leave it). */
export function capabilitiesFromState(state: {
	readonly providers: readonly LocalProvider[];
	readonly folders: readonly string[];
	readonly detected?: readonly LocalProvider[];
	readonly planModels?: Partial<
		Record<LocalProvider, readonly LocalPlanModel[]>
	>;
	/** Folder path to the repository (`owner/name`) its GitHub remote points at. */
	readonly repos?: Readonly<Record<string, string>>;
	/**
	 * Local-only chats: nothing about the computer's folders (name, path,
	 * repository) leaves it; only providers and models are reported.
	 */
	readonly omitFolders?: boolean;
}): DeviceCapabilities {
	const detected = (state.detected ?? []).filter(
		(id) => !state.providers.includes(id),
	);
	const planModels = Object.fromEntries(
		Object.entries(state.planModels ?? {}).flatMap(([key, models]) =>
			models?.length && (state.providers as readonly string[]).includes(key)
				? [
						[
							key,
							models.map(({ id, label, fast, contextWindow }) => ({
								id,
								label,
								...(fast ? { fast: true } : {}),
								...(contextWindow ? { contextWindow } : {}),
							})),
						],
					]
				: [],
		),
	);
	return {
		providers: [...state.providers],
		...(detected.length ? { detected } : {}),
		...(Object.keys(planModels).length ? { planModels } : {}),
		folders: state.omitFolders
			? []
			: state.folders.map((path) => ({
					name: folderLabel(path),
					path,
					...(state.repos?.[path] ? { repo: state.repos[path] } : {}),
				})),
	};
}

/** The models a reported capability set offers, as the composer's picker lists them. */
export function capabilityModels(caps: {
	readonly providers: readonly LocalProvider[];
	readonly planModels?:
		| Partial<Record<LocalProvider, readonly LocalPlanModel[]>>
		| undefined;
}): LocalModelOption[] {
	return localModelOptions(caps.providers, caps.planModels ?? {});
}

/**
 * Whether a new chat may go to this computer, in this folder, on this model:
 * the folder and the model must be ones the computer reported. A computer
 * that reported nothing (an older app) is trusted as before.
 */
export function localPlaceAllowed(
	caps: DeviceCapabilities | null,
	place: { readonly folder: string },
	modelId: string,
): { ok: true } | { ok: false; reason: string } {
	if (!parseLocalRouteId(modelId))
		return { ok: false, reason: "Choose a model on that computer." };
	if (!caps) return { ok: true };
	if (!caps.folders.some((folder) => folder.path === place.folder))
		return {
			ok: false,
			reason: "That computer did not offer this folder. Pick another.",
		};
	if (!capabilityModels(caps).some((model) => model.id === modelId))
		return {
			ok: false,
			reason: "That computer did not offer this model. Pick another.",
		};
	return { ok: true };
}

/** The one label for the computer the app runs on, from the first render. */
export const THIS_COMPUTER_LABEL = "This computer";

export type ComputerChoice = {
	readonly id: string;
	/** What the chip and the list say: "This computer" for the app's own computer, else its name. */
	readonly name: string;
	/** The computer's own name, shown small after it is known; never the main label of this computer. */
	readonly hostname?: string;
	readonly online: boolean;
	/** This is the computer the app runs on. */
	readonly here: boolean;
	readonly disabled: boolean;
	/** Why it cannot be picked, in a word or two. */
	readonly note?: "offline" | "not set up" | "remote starts off";
	readonly folders: DeviceCapabilities["folders"];
	readonly models: LocalModelOption[];
};

/** A computer as the owner's list has it (localDevicesFn). */
export type ListedComputer = {
	readonly id: string;
	readonly name: string;
	readonly online: boolean;
	/** What it reported; `folders` is absent for a local-only user's computer (the server keeps none: the web asks the computer). */
	readonly capabilities:
		| (Omit<DeviceCapabilities, "folders"> & {
				readonly folders?: DeviceCapabilities["folders"];
		  })
		| null;
	/**
	 * "Let my other devices start chats here": off means only the app on that
	 * computer may start chats there. Absent (an older server) is not a refusal.
	 */
	readonly remoteStarts?: boolean;
};

/** The desktop app's own state, as far as the composer needs it. */
export type HereState = {
	readonly paired: boolean;
	readonly deviceId: string | null;
	readonly runner: "off" | "running" | "refused";
	readonly providers: readonly LocalProvider[];
	readonly folders: readonly string[];
	readonly detected?: readonly LocalProvider[];
	readonly planModels?: Partial<
		Record<LocalProvider, readonly LocalPlanModel[]>
	>;
};

/** This computer first, then ready ones, then those still to set up, then offline ones. */
function byUsefulness(choices: ComputerChoice[]) {
	const rank = (choice: ComputerChoice) =>
		choice.here
			? 0
			: !choice.disabled
				? 1
				: choice.note === "not set up" || choice.note === "remote starts off"
					? 2
					: 3;
	return choices.sort((a, b) => rank(a) - rank(b));
}

/**
 * The composer's "Where it runs" computers, from the owner's list: offline
 * ones are disabled, and so is one that reported no folder or no model.
 */
export function computerChoices(
	devices: readonly ListedComputer[],
	hereDeviceId: string | null,
): ComputerChoice[] {
	return byUsefulness(
		devices.map((device): ComputerChoice => {
			const models = device.capabilities
				? capabilityModels(device.capabilities)
				: [];
			const folders = device.capabilities?.folders ?? [];
			const ready = folders.length > 0 && models.length > 0;
			const here = device.id === hereDeviceId;
			// Another client may not start chats on a computer that has not
			// allowed it; the app on that computer always may.
			const blocked = !here && device.remoteStarts === false;
			return {
				id: device.id,
				name: here ? THIS_COMPUTER_LABEL : device.name,
				...(here ? { hostname: device.name } : {}),
				online: device.online,
				here,
				disabled: !device.online || !ready || blocked,
				...(!device.online
					? { note: "offline" as const }
					: blocked
						? { note: "remote starts off" as const }
						: !ready
							? { note: "not set up" as const }
							: {}),
				folders,
				models,
			};
		}),
	);
}

/**
 * The computer a composer sends to: a new chat needs a computer that can be
 * picked; a follow-up into a chat already on it stays on that computer's
 * models while it is closed to remote starts (the setting gates new chats
 * only, domain/remote-starts.ts) or offline (the server then says so:
 * "<name> is offline. Open ytimesy there"), not on the cloud picker.
 */
export function choiceForChat(
	choices: readonly ComputerChoice[],
	deviceId: string | null,
	newChat: boolean,
): ComputerChoice | undefined {
	return choices.find(
		(choice) =>
			choice.id === deviceId &&
			(!choice.disabled || (!newChat && choice.models.length > 0)),
	);
}

/**
 * The same, with this computer read from the app itself (its keys and folders
 * now, not as its last heartbeat said). It is usable with a key before it has a
 * folder: the folder chip adds one.
 */
export function composerComputers(
	devices: readonly ListedComputer[],
	here: HereState | null,
): ComputerChoice[] {
	const listed = computerChoices(devices, here?.deviceId ?? null);
	if (!here?.paired || !here.deviceId) return listed;
	const live = capabilitiesFromState(here);
	const models = capabilityModels(live);
	const ready = models.length > 0 && here.runner !== "refused";
	const choice: ComputerChoice = {
		id: here.deviceId,
		name: THIS_COMPUTER_LABEL,
		...(devices.find((d) => d.id === here.deviceId)
			? { hostname: devices.find((d) => d.id === here.deviceId)?.name }
			: {}),
		online: here.runner === "running",
		here: true,
		disabled: !ready,
		...(!ready
			? {
					note:
						models.length === 0
							? ("not set up" as const)
							: ("offline" as const),
				}
			: {}),
		folders: live.folders,
		models,
	};
	return byUsefulness([
		...listed.filter((existing) => existing.id !== here.deviceId),
		choice,
	]);
}

/**
 * The folders a browser's composer offers on a local-only user's computer: the
 * server holds none (nothing about a computer's folders is kept), so they come
 * from the computer's own live list. Each has an opaque id the computer gave;
 * the id stands where a path would (the composer passes it back, the computer
 * maps it to the folder). A computer the map says nothing of is unchanged.
 */
export function withLiveFolders(
	devices: readonly ListedComputer[],
	folders: ReadonlyMap<string, readonly { id: string; name: string }[]>,
): ListedComputer[] {
	return devices.map((device) => {
		const live = folders.get(device.id);
		if (!live) return device;
		return {
			...device,
			capabilities: {
				providers: [],
				...(device.capabilities ?? {}),
				folders: live.map((folder) => ({ name: folder.name, path: folder.id })),
			},
		};
	});
}

type OwnersList =
	| {
			readonly enabled: boolean;
			readonly devices: readonly { readonly id: string }[];
	  }
	| null
	| undefined;

/**
 * A pairing the server does not know: the app still holds an identity and a
 * device id, but the owner's list (read with local chats on) has no such
 * computer: the database was reset, the computer was removed on the web, or
 * the app points at another environment. A list that is not available says
 * nothing.
 */
export function isStalePairing(
	here: { readonly paired: boolean; readonly deviceId: string | null } | null,
	view: OwnersList,
) {
	return Boolean(
		here?.paired &&
			here.deviceId &&
			view?.enabled &&
			!view.devices.some((device) => device.id === here.deviceId),
	);
}

/**
 * The app's state with a stale pairing taken away, so the composer and
 * Settings treat the computer as not paired until the app has unpaired itself.
 */
export function unlessStalePairing<
	T extends { readonly paired: boolean; readonly deviceId: string | null },
>(here: T | null, view: OwnersList): T | null {
	if (!here || !isStalePairing(here, view)) return here;
	return { ...here, paired: false, deviceId: null };
}

/** Why the app turned itself off, as Settings says it. */
export const STALE_PAIRING_REASON =
	"This computer is no longer in your account.";

/**
 * Why choosing Cloud in the composer cannot take effect, or null. With no
 * cloud model to send with, the choice would fall back to this computer
 * without a word: the composer says why and keeps the place the person sees.
 */
export function cloudChoiceBlock(cloudModelId: string): string | null {
	return cloudModelId
		? null
		: "Cloud needs a cloud model. Connect one in the model picker.";
}

/**
 * Whether the new-chat composer shows "Where it runs", and, in the desktop
 * app, the one short line that says what this computer still needs. Nothing
 * when the server has local chats off (Settings says so) or in a browser
 * with no paired computer.
 */
export function whereItRunsView(input: {
	/** The server's answer; undefined until it arrives. */
	readonly serverEnabled: boolean | undefined;
	readonly choices: readonly ComputerChoice[];
	/** The desktop app's state; null in a browser. */
	readonly here: HereState | null;
}): { show: false } | { show: true; hint?: string } {
	if (input.serverEnabled !== true) return { show: false };
	if (input.here && !input.here.paired)
		return { show: true, hint: "This computer: set up" };
	const here = input.choices.find((choice) => choice.here);
	if (input.here && here?.disabled) {
		return {
			show: true,
			hint:
				input.here.providers.length === 0
					? "This computer: add a key or sign in"
					: "This computer: not connected",
		};
	}
	return input.choices.length > 0 ? { show: true } : { show: false };
}
