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
		planModels: z
			.partialRecord(
				provider,
				z
					.array(
						z.object({ id: z.string().max(200), label: z.string().max(200) }),
					)
					.max(100),
			)
			.optional(),
		folders: z
			.array(
				z.object({
					name: z.string().min(1).max(200),
					path: z.string().min(1).max(1024),
				}),
			)
			.max(100),
	})
	.strict();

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
	readonly planModels?: Partial<
		Record<LocalProvider, readonly LocalPlanModel[]>
	>;
}): DeviceCapabilities {
	const planModels = Object.fromEntries(
		Object.entries(state.planModels ?? {}).flatMap(([key, models]) =>
			models?.length && (state.providers as readonly string[]).includes(key)
				? [[key, models.map(({ id, label }) => ({ id, label }))]]
				: [],
		),
	);
	return {
		providers: [...state.providers],
		...(Object.keys(planModels).length ? { planModels } : {}),
		folders: state.folders.map((path) => ({ name: folderLabel(path), path })),
	};
}

/** The models a reported capability set offers, as the composer's picker lists them. */
export function capabilityModels(caps: DeviceCapabilities): LocalModelOption[] {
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

export type ComputerChoice = {
	readonly id: string;
	readonly name: string;
	readonly online: boolean;
	/** This is the computer the app runs on. */
	readonly here: boolean;
	readonly disabled: boolean;
	/** Why it cannot be picked, in a word or two. */
	readonly note?: "offline" | "not set up";
	readonly folders: DeviceCapabilities["folders"];
	readonly models: LocalModelOption[];
};

/**
 * The composer's "Where it runs" computers: the one you are on first, then
 * online ones, then offline ones (disabled). A computer that reported no
 * folder or no model cannot take a chat yet.
 */
export function computerChoices(
	devices: readonly {
		readonly id: string;
		readonly name: string;
		readonly online: boolean;
		readonly capabilities: DeviceCapabilities | null;
	}[],
	hereDeviceId: string | null,
): ComputerChoice[] {
	const rank = (choice: ComputerChoice) =>
		choice.here
			? 0
			: !choice.disabled
				? 1
				: choice.note === "not set up"
					? 2
					: 3;
	return devices
		.map((device): ComputerChoice => {
			const models = device.capabilities
				? capabilityModels(device.capabilities)
				: [];
			const folders = device.capabilities?.folders ?? [];
			const ready = folders.length > 0 && models.length > 0;
			return {
				id: device.id,
				name: device.name,
				online: device.online,
				here: device.id === hereDeviceId,
				disabled: !device.online || !ready,
				...(!device.online
					? { note: "offline" as const }
					: !ready
						? { note: "not set up" as const }
						: {}),
				folders,
				models,
			};
		})
		.sort((a, b) => rank(a) - rank(b));
}
