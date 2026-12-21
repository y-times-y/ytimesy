import {
	DATA_NAME,
	MOD_DATA_LIMITS,
	type ModDataValue,
} from "../../../../src/domain/mod-data.ts";

/**
 * The latest value each running plugin published, per key, in the main
 * process. A plugin's data is gone the moment its process stops (crash, off,
 * safe mode), and everything is bounded: the key's name, the size of a value,
 * how often a plugin may publish and how many keys it keeps. The key space
 * is per plugin (a plugin id and a key), so a plugin never touches another's.
 */
export type DataHubEvent = {
	readonly plugin: string;
	readonly key: string;
	readonly data: ModDataValue | null;
};

export type PublishOutcome =
	| "ok"
	| "bad-key"
	| "too-large"
	| "too-fast"
	| "too-many-keys"
	| "not-json";

export function createDataHub(input: {
	readonly onEvent: (event: DataHubEvent) => void;
	readonly now?: () => number;
}) {
	const now = input.now ?? Date.now;
	const values = new Map<string, Map<string, { json: string; at: number }>>();
	const recent = new Map<string, number[]>();

	return {
		/** `json` is the value as JSON text, as the plugin's process sent it. */
		publish(plugin: string, key: string, json: unknown): PublishOutcome {
			if (typeof key !== "string" || !DATA_NAME.test(key)) return "bad-key";
			if (typeof json !== "string") return "not-json";
			if (Buffer.byteLength(json) > MOD_DATA_LIMITS.maxBytes)
				return "too-large";
			let parsed: unknown;
			try {
				parsed = JSON.parse(json);
			} catch {
				return "not-json";
			}
			const at = now();
			const stamps = (recent.get(plugin) ?? []).filter((t) => at - t < 1000);
			if (stamps.length >= MOD_DATA_LIMITS.maxPerSecond) {
				recent.set(plugin, stamps);
				return "too-fast";
			}
			recent.set(plugin, [...stamps, at]);
			const own = values.get(plugin) ?? new Map();
			if (!own.has(key) && own.size >= MOD_DATA_LIMITS.maxKeys)
				return "too-many-keys";
			own.set(key, { json, at });
			values.set(plugin, own);
			input.onEvent({ plugin, key, data: { value: parsed, at } });
			return "ok";
		},
		get(plugin: string, key: string): ModDataValue | null {
			const found = values.get(plugin)?.get(key);
			return found ? { value: JSON.parse(found.json), at: found.at } : null;
		},
		keys: (plugin: string) => [...(values.get(plugin)?.keys() ?? [])],
		/** The plugin stopped: its data goes, and panels are told. */
		clear(plugin: string) {
			const own = values.get(plugin);
			values.delete(plugin);
			recent.delete(plugin);
			for (const key of own?.keys() ?? [])
				input.onEvent({ plugin, key, data: null });
		},
	};
}

export type DataHub = ReturnType<typeof createDataHub>;
