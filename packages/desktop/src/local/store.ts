/**
 * What this computer keeps for local chats (docs/local-execution.md), in
 * `<userData>/local-chats.json`: the device identity and the model keys,
 * both encrypted with the OS keychain (Electron safeStorage, given here as a
 * `Cipher`), and the folders the user picked. Nothing here is ever sent to
 * the page except which providers have a key and the folder paths.
 */
import fs from "node:fs";
import path from "node:path";
import type {
	DevicePairing,
	LocalChatsState,
} from "../../../../src/domain/desktop-bridge.ts";
import {
	isLocalProvider,
	LOCAL_PROVIDERS,
	type LocalProvider,
} from "../../../../src/domain/local-route.ts";

export type Cipher = {
	encrypt(plain: string): string;
	decrypt(sealed: string): string;
};

type Saved = {
	version: 1;
	device?: {
		deviceId: string;
		identity: string;
		edgeUrl: string;
		expiresAt: number;
	};
	keys: Partial<Record<LocalProvider, string>>;
	folders: string[];
};

const EMPTY: Saved = { version: 1, keys: {}, folders: [] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class LocalChatsStore {
	private saved: Saved;
	private readonly file: string;

	constructor(
		directory: string,
		private readonly cipher: Cipher,
	) {
		this.file = path.join(directory, "local-chats.json");
		this.saved = this.read();
	}

	private read(): Saved {
		try {
			const value = JSON.parse(fs.readFileSync(this.file, "utf8")) as Saved;
			if (value?.version !== 1) return structuredClone(EMPTY);
			return {
				version: 1,
				...(value.device ? { device: value.device } : {}),
				keys: Object.fromEntries(
					Object.entries(value.keys ?? {}).filter(([provider]) =>
						isLocalProvider(provider),
					),
				),
				folders: (value.folders ?? []).filter(
					(folder): folder is string => typeof folder === "string",
				),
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

	pair(pairing: DevicePairing) {
		if (!UUID.test(pairing.deviceId)) throw new Error("Invalid device id.");
		if (!/^ytdi1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(pairing.identity))
			throw new Error("Invalid device identity.");
		const edge = new URL(pairing.edgeUrl);
		if (
			edge.protocol !== "https:" &&
			!["localhost", "127.0.0.1"].includes(edge.hostname)
		)
			throw new Error("The edge must be reached over https.");
		this.saved.device = {
			deviceId: pairing.deviceId,
			identity: this.cipher.encrypt(pairing.identity),
			edgeUrl: edge.origin,
			expiresAt: Number(pairing.expiresAt) || 0,
		};
		this.write();
	}

	unpair() {
		delete this.saved.device;
		this.write();
	}

	/** The identity and edge for the runner; null when not paired or unreadable. */
	device() {
		const device = this.saved.device;
		if (!device) return null;
		try {
			return {
				deviceId: device.deviceId,
				identity: this.cipher.decrypt(device.identity),
				edgeUrl: device.edgeUrl,
				expiresAt: device.expiresAt,
			};
		} catch {
			return null;
		}
	}

	setKey(provider: LocalProvider, key: string | null) {
		if (!isLocalProvider(provider)) throw new Error("Unknown provider.");
		const trimmed = key?.trim();
		if (trimmed && trimmed.length > 500)
			throw new Error("That key is too long.");
		if (trimmed) this.saved.keys[provider] = this.cipher.encrypt(trimmed);
		else delete this.saved.keys[provider];
		this.write();
	}

	keys(): Partial<Record<LocalProvider, string>> {
		const keys: Partial<Record<LocalProvider, string>> = {};
		for (const provider of LOCAL_PROVIDERS) {
			const sealed = this.saved.keys[provider];
			if (!sealed) continue;
			try {
				keys[provider] = this.cipher.decrypt(sealed);
			} catch {
				// A key sealed by another keychain (a copied profile) is dropped.
			}
		}
		return keys;
	}

	addFolder(folder: string) {
		const resolved = path.resolve(folder);
		if (!this.saved.folders.includes(resolved)) {
			this.saved.folders.push(resolved);
			this.write();
		}
		return resolved;
	}

	removeFolder(folder: string) {
		this.saved.folders = this.saved.folders.filter((item) => item !== folder);
		this.write();
	}

	folders() {
		return [...this.saved.folders];
	}

	/** Whether a chat's folder (from the cloud) is one picked on this computer. */
	allows(folder: string) {
		const resolved = path.resolve(folder);
		return this.saved.folders.includes(resolved);
	}

	state(runner: {
		readonly status: LocalChatsState["runner"];
		readonly running: number;
		readonly message?: string;
	}): LocalChatsState {
		const device = this.saved.device;
		return {
			paired: Boolean(device),
			deviceId: device?.deviceId ?? null,
			expiresAt: device?.expiresAt ?? null,
			runner: runner.status,
			running: runner.running,
			...(runner.message ? { message: runner.message } : {}),
			providers: LOCAL_PROVIDERS.filter((provider) =>
				Boolean(this.saved.keys[provider]),
			),
			folders: this.folders(),
		};
	}
}
