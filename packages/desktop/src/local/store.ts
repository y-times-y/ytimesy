/**
 * What this computer keeps for local chats (docs/local-execution.md), in
 * `<userData>/local-chats.json`: the device identity and the model keys,
 * both encrypted with the OS keychain (Electron safeStorage, given here as a
 * `Cipher`), and the folders the user picked. Nothing here is ever sent to
 * the page except which providers have a key and the folder paths.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
	DevicePairing,
	LocalChatsState,
} from "../../../../src/domain/desktop-bridge.ts";
import {
	isLocalProvider,
	isLocalSignInProvider,
	LOCAL_PROVIDERS,
	type LocalPlanModel,
	type LocalProvider,
} from "../../../../src/domain/local-route.ts";
import { folderKey, sameFolder } from "./folder-key.ts";

/**
 * The OS keychain, through Electron's async safeStorage (the sync forms are
 * deprecated in Electron 45). Values are unsealed once at open and held in
 * memory; a write seals first, then saves.
 */
export type Cipher = {
	encrypt(plain: string): Promise<string>;
	decrypt(sealed: string): Promise<string>;
};

type Saved = {
	version: 1;
	device?: {
		deviceId: string;
		identity: string;
		edgeUrl: string;
		expiresAt: number;
	};
	/**
	 * The computer the app was last paired as (not secret). An unpair that was
	 * not the user's choice keeps it, so the page can renew that same
	 * computer instead of adding another.
	 */
	lastDeviceId?: string;
	/**
	 * A random id of this install (not secret, never derived from the machine):
	 * pairing sends it so the server knows a computer that pairs again after a
	 * lost identity (changed keys, a reset) is the same computer, not a second
	 * one. It stays through unpairing and turning off.
	 */
	computerKey?: string;
	/**
	 * The person turned this computer off (Settings > This computer, or its
	 * removal): the app does not pair it by itself until it is turned on.
	 */
	turnedOff?: boolean;
	keys: Partial<Record<LocalProvider, string>>;
	folders: string[];
	/**
	 * Picked folders where the user turned the default-branch push guard OFF.
	 * Absent from this list means the guard is on (the default); the cloud
	 * has no say.
	 */
	unguardedFolders?: string[];
	/**
	 * A chat's recorded folder (as the cloud or the import names it) that the
	 * person replaced by choosing a verified folder here: recorded -> picked.
	 * Only a folder in `folders` can be the target; the recorded string never
	 * reaches the disk, only the picked folder does.
	 */
	folderAliases?: Record<string, string>;
	/** A plan's own models (the ChatGPT plan's catalog); not secret. */
	planModels?: Partial<Record<LocalProvider, LocalPlanModel[]>>;
	/** When each of those lists was read (epoch ms). */
	planModelsReadAt?: Partial<Record<LocalProvider, number>>;
	/** xAI ended the Grok sign-in kept here, and nothing took its place. */
	grokSignedOut?: true;
};

const EMPTY: Saved = { version: 1, keys: {}, folders: [] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class LocalChatsStore {
	private saved: Saved;
	private readonly file: string;
	/** The identity and keys, unsealed (memory only). A value the keychain cannot open is absent. */
	private plain: {
		identity: string | null;
		keys: Partial<Record<LocalProvider, string>>;
	} = { identity: null, keys: {} };

	private constructor(
		directory: string,
		private readonly cipher: Cipher,
	) {
		this.file = path.join(directory, "local-chats.json");
		this.saved = this.read();
	}

	/** Reads the file and unseals what the keychain holds. */
	static async open(directory: string, cipher: Cipher) {
		const store = new LocalChatsStore(directory, cipher);
		await store.unseal();
		return store;
	}

	private async unseal() {
		const device = this.saved.device;
		if (device)
			this.plain.identity = await this.cipher
				.decrypt(device.identity)
				.catch(() => null);
		for (const provider of LOCAL_PROVIDERS) {
			const sealed = this.saved.keys[provider];
			if (!sealed) continue;
			try {
				this.plain.keys[provider] = await this.cipher.decrypt(sealed);
			} catch {
				// A key sealed by another keychain (a copied profile) is dropped.
			}
		}
	}

	private read(): Saved {
		try {
			const value = JSON.parse(fs.readFileSync(this.file, "utf8")) as Saved;
			if (value?.version !== 1) return structuredClone(EMPTY);
			return {
				version: 1,
				...(value.device ? { device: value.device } : {}),
				...(typeof value.lastDeviceId === "string" &&
				UUID.test(value.lastDeviceId)
					? { lastDeviceId: value.lastDeviceId }
					: {}),
				...(typeof value.computerKey === "string" &&
				UUID.test(value.computerKey)
					? { computerKey: value.computerKey }
					: {}),
				...(value.turnedOff === true ? { turnedOff: true } : {}),
				keys: Object.fromEntries(
					Object.entries(value.keys ?? {}).filter(([provider]) =>
						isLocalProvider(provider),
					),
				),
				folders: (value.folders ?? []).filter(
					(folder): folder is string => typeof folder === "string",
				),
				...(Array.isArray(value.unguardedFolders)
					? {
							unguardedFolders: value.unguardedFolders.filter(
								(folder): folder is string => typeof folder === "string",
							),
						}
					: {}),
				...(value.folderAliases && typeof value.folderAliases === "object"
					? {
							folderAliases: Object.fromEntries(
								Object.entries(value.folderAliases).filter(
									(entry): entry is [string, string] =>
										typeof entry[1] === "string",
								),
							),
						}
					: {}),
				...(value.planModels ? { planModels: value.planModels } : {}),
				...(value.planModelsReadAt
					? { planModelsReadAt: value.planModelsReadAt }
					: {}),
				...(value.grokSignedOut === true ? { grokSignedOut: true } : {}),
			};
		} catch {
			return structuredClone(EMPTY);
		}
	}

	private write() {
		fs.mkdirSync(path.dirname(this.file), { recursive: true });
		const temporary = `${this.file}.${process.pid}.tmp`;
		fs.writeFileSync(temporary, JSON.stringify(this.saved), { mode: 0o600 });
		fs.renameSync(temporary, this.file);
	}

	async pair(pairing: DevicePairing) {
		if (!UUID.test(pairing.deviceId)) throw new Error("Invalid device id.");
		if (!/^ytdi1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(pairing.identity))
			throw new Error("Invalid device identity.");
		const edge = new URL(pairing.edgeUrl);
		if (
			edge.protocol !== "https:" &&
			!["localhost", "127.0.0.1"].includes(edge.hostname)
		)
			throw new Error("The edge must be reached over https.");
		const sealed = await this.cipher.encrypt(pairing.identity);
		this.plain.identity = pairing.identity;
		this.saved.device = {
			deviceId: pairing.deviceId,
			identity: sealed,
			edgeUrl: edge.origin,
			expiresAt: Number(pairing.expiresAt) || 0,
		};
		this.saved.lastDeviceId = pairing.deviceId;
		// Pairing is the way back on: the person's choice to be off ends here.
		delete this.saved.turnedOff;
		this.write();
	}

	/**
	 * Forgets the pairing for a reason that is not the person's choice (an
	 * expired identity, a different account, a database reset): the app pairs
	 * again by itself.
	 */
	unpair() {
		delete this.saved.device;
		this.plain.identity = null;
		this.write();
	}

	/** The person's choice: unpaired, and not paired again until they turn it on. */
	turnOff() {
		delete this.saved.device;
		this.plain.identity = null;
		this.saved.turnedOff = true;
		this.write();
	}

	/** Whether the app may pair this computer by itself (not turned off). */
	autoPairs() {
		return this.saved.turnedOff !== true;
	}

	lastDeviceId() {
		return this.saved.lastDeviceId ?? null;
	}

	/** This install's random id; made and saved on first use. */
	computerKey() {
		if (!this.saved.computerKey) {
			this.saved.computerKey = crypto.randomUUID();
			this.write();
		}
		return this.saved.computerKey;
	}

	/** The identity and edge for the runner; null when not paired or unreadable. */
	device() {
		const device = this.saved.device;
		if (!device || !this.plain.identity) return null;
		return {
			deviceId: device.deviceId,
			identity: this.plain.identity,
			edgeUrl: device.edgeUrl,
			expiresAt: device.expiresAt,
		};
	}

	async setKey(provider: LocalProvider, key: string | null) {
		if (!isLocalProvider(provider)) throw new Error("Unknown provider.");
		const trimmed = key?.trim();
		// A plan's sign-in (tokens) is longer than any API key.
		if (
			trimmed &&
			trimmed.length >
				(isLocalSignInProvider(provider) ||
				(provider === "xai" && trimmed.startsWith("{"))
					? 32_000
					: 500)
		)
			throw new Error("That key is too long.");
		if (trimmed) {
			this.saved.keys[provider] = await this.cipher.encrypt(trimmed);
			this.plain.keys[provider] = trimmed;
		} else {
			delete this.saved.keys[provider];
			delete this.plain.keys[provider];
			this.dropPlanModels(provider);
		}
		if (provider === "xai") delete this.saved.grokSignedOut;
		this.write();
	}

	/** xAI no longer accepts the Grok sign-in kept here: it goes, and the app says so until there is another. */
	async endGrokSignIn() {
		await this.setKey("xai", null);
		this.saved.grokSignedOut = true;
		this.write();
	}

	grokSignedOut() {
		return this.saved.grokSignedOut === true;
	}

	private dropPlanModels(provider: LocalProvider) {
		if (this.saved.planModels) delete this.saved.planModels[provider];
		if (this.saved.planModelsReadAt)
			delete this.saved.planModelsReadAt[provider];
	}

	/** Another login took this provider's place: the old login's models are not its own. */
	forgetPlanModels(provider: LocalProvider) {
		this.dropPlanModels(provider);
		this.write();
	}

	/** When the provider's list was last read (epoch ms); 0 when never. */
	planModelsReadAt(provider: LocalProvider): number {
		const at = this.saved.planModelsReadAt?.[provider];
		return typeof at === "number" ? at : 0;
	}

	/** A plan's models, as last read from its catalog (shown in the picker). */
	setPlanModels(provider: LocalProvider, models: readonly LocalPlanModel[]) {
		this.saved.planModels = {
			...this.saved.planModels,
			[provider]: models
				.filter(
					(model) =>
						typeof model?.id === "string" &&
						model.id.length > 0 &&
						model.id.length <= 200,
				)
				.slice(0, 100)
				.map((model) => ({
					id: model.id,
					label: String(model.label || model.id).slice(0, 120),
					// The plan lists a Fast speed for it (the picker's Speed row).
					...(model.fast === true ? { fast: true } : {}),
				})),
		};
		this.saved.planModelsReadAt = {
			...this.saved.planModelsReadAt,
			[provider]: Date.now(),
		};
		this.write();
	}

	keys(): Partial<Record<LocalProvider, string>> {
		return { ...this.plain.keys };
	}

	addFolder(folder: string) {
		const resolved = path.resolve(folder);
		const existing = this.saved.folders.find((item) =>
			sameFolder(item, resolved),
		);
		if (existing) return existing;
		this.saved.folders.push(resolved);
		this.write();
		return resolved;
	}

	removeFolder(folder: string) {
		this.saved.folders = this.saved.folders.filter((item) => item !== folder);
		this.saved.unguardedFolders = this.saved.unguardedFolders?.filter(
			(item) => item !== folder,
		);
		if (this.saved.folderAliases)
			this.saved.folderAliases = Object.fromEntries(
				Object.entries(this.saved.folderAliases).filter(
					([, target]) => target !== folder,
				),
			);
		this.write();
	}

	folders() {
		return [...this.saved.folders];
	}

	/** Turns the default-branch push guard on (the default) or off for a picked folder. */
	setDefaultPushGuard(folder: string, guard: boolean) {
		const resolved = this.saved.folders.find((item) =>
			sameFolder(item, folder),
		);
		if (!resolved)
			throw new Error("That folder was not picked on this computer.");
		const others = (this.saved.unguardedFolders ?? []).filter(
			(item) => item !== resolved,
		);
		this.saved.unguardedFolders = guard ? others : [...others, resolved];
		this.write();
	}

	/** Picked folders where the guard is off; every other folder has it on. */
	unguardedFolders() {
		return this.saved.folders.filter((folder) =>
			(this.saved.unguardedFolders ?? []).includes(folder),
		);
	}

	/** Whether a chat's folder (from the cloud) is one picked on this computer. */
	allows(folder: string) {
		return this.allowedFolder(folder) !== null;
	}

	/**
	 * The picked folder a chat's folder stands for, as stored (the work is
	 * then done on that, never on the string the page sent): the same folder
	 * under another spelling, or the folder the person chose in place of a
	 * recorded one that was gone or elsewhere. Null when it is neither.
	 */
	allowedFolder(folder: string) {
		const direct = this.saved.folders.find((item) => sameFolder(item, folder));
		if (direct) return direct;
		const key = folderKey(folder);
		for (const [recorded, target] of Object.entries(
			this.saved.folderAliases ?? {},
		))
			if (folderKey(recorded) === key && this.saved.folders.includes(target))
				return target;
		return null;
	}

	/** The person chose `picked` for the chat whose recorded folder is `recorded`. */
	addFolderAlias(recorded: string, picked: string) {
		const target = this.saved.folders.find((item) => sameFolder(item, picked));
		if (!target)
			throw new Error("That folder was not picked on this computer.");
		this.saved.folderAliases = {
			...(this.saved.folderAliases ?? {}),
			[folderKey(recorded)]: target,
		};
		this.write();
		return target;
	}

	state(runner: {
		readonly status: LocalChatsState["runner"];
		readonly running: number;
		readonly message?: string;
		/** The runner died and is starting again. */
		readonly restarting?: boolean;
	}): LocalChatsState {
		// A saved connection this app cannot decrypt (the keychain item changed
		// or was removed) is no connection: not paired, with the reason.
		const unreadable = Boolean(this.saved.device) && this.device() === null;
		const device = unreadable ? undefined : this.saved.device;
		return {
			paired: Boolean(device),
			...(unreadable
				? {
						message:
							"This computer's saved connection could not be read. It connects again by itself.",
					}
				: {}),
			deviceId: device?.deviceId ?? null,
			lastDeviceId: this.saved.lastDeviceId ?? null,
			computerKey: this.computerKey(),
			autoPair: this.autoPairs(),
			expiresAt: device?.expiresAt ?? null,
			runner: runner.status,
			running: runner.running,
			...(runner.restarting ? { restarting: true } : {}),
			...(runner.message ? { message: runner.message } : {}),
			// Only a login this app could unseal: one the keychain cannot open is
			// not connected (the runner holds no key for it, so a send would fail).
			providers: LOCAL_PROVIDERS.filter((provider) =>
				Boolean(this.plain.keys[provider]),
			),
			folders: this.folders(),
			...(this.unguardedFolders().length
				? { defaultPushGuardOff: this.unguardedFolders() }
				: {}),
			...(this.saved.planModels ? { planModels: this.saved.planModels } : {}),
		};
	}
}
