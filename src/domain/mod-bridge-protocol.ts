import { DATA_NAME, MOD_DATA_LIMITS, type ModDataCode } from "./mod-data";
import type { WebModManifest } from "./mod-manifest";
import { checkPartCall, type PartCall } from "./mod-parts";
import {
	checkSurfaceCall,
	SURFACE_METHODS,
	type SurfaceCall,
} from "./mod-surface-calls";

/**
 * The messages between a mod's sandboxed frame and the app (the frame's own
 * side is MOD_SDK_SCRIPT in mod-frame.ts). The app knows which mod a message
 * came from by the frame it came from, never by anything the message says,
 * and checks every call against that mod's manifest before doing it.
 *
 * Frame to app:
 * - `{ ytimesyMod: 1, id, method, params }` a call; answered with `{ id, result }` or `{ id, error }`
 * - `{ ytimesyMod: 1, type: "ready" }` the mod loaded
 * - `{ ytimesyMod: 1, type: "crash", message }` an uncaught error
 * - `{ ytimesyMod: 1, type: "resize", height }` a page slot's content height
 * App to frame: `{ ytimesyMod: 1, type: "event", name, data }`.
 */
export type FrameMessage =
	| {
			readonly kind: "call";
			readonly id: number;
			readonly method: string;
			readonly params: Record<string, unknown>;
	  }
	| { readonly kind: "ready" }
	/** The graphics process restarted: the page's canvases came back empty. */
	| { readonly kind: "canvases-lost" }
	| { readonly kind: "crash"; readonly message: string }
	| { readonly kind: "resize"; readonly height: number };

export function parseFrameMessage(data: unknown): FrameMessage | null {
	if (!data || typeof data !== "object") return null;
	const message = data as Record<string, unknown>;
	if (message.ytimesyMod !== 1) return null;
	if (message.type === "ready") return { kind: "ready" };
	if (message.type === "canvases-lost") return { kind: "canvases-lost" };
	if (message.type === "crash")
		return {
			kind: "crash",
			message: String(message.message ?? "").slice(0, 300),
		};
	if (message.type === "resize" && typeof message.height === "number")
		return {
			kind: "resize",
			height: Math.max(0, Math.min(2000, message.height)),
		};
	if (
		typeof message.id === "number" &&
		Number.isInteger(message.id) &&
		typeof message.method === "string"
	)
		return {
			kind: "call",
			id: message.id,
			method: message.method.slice(0, 40),
			params:
				message.params && typeof message.params === "object"
					? (message.params as Record<string, unknown>)
					: {},
		};
	return null;
}

const MAX_SEND = 20_000;
const MAX_INSERT = 20_000;
const MAX_STORED = 64_000;
const MAX_KEY = 100;
const MAX_STATUS = 40;
const MAX_BODY = 256_000;

/** A call the manifest allows, with its input checked and shaped. */
export type ModCall =
	| { readonly method: "chat.read" }
	| { readonly method: "composer.insert"; readonly text: string }
	| { readonly method: "chat.send"; readonly text: string }
	| { readonly method: "storage.get"; readonly key: string }
	| {
			readonly method: "storage.set";
			readonly key: string;
			readonly value: string;
	  }
	| { readonly method: "storage.remove"; readonly key: string }
	| {
			readonly method: "net.fetch";
			readonly url: string;
			readonly host: string;
			readonly httpMethod: "GET" | "POST";
			readonly headers: Readonly<Record<string, string>>;
			readonly body: string | null;
	  }
	| {
			readonly method: "status.set";
			readonly slot: string;
			readonly text: string;
	  }
	| {
			readonly method: "data.get" | "data.subscribe" | "data.unsubscribe";
			readonly plugin: string;
			readonly key: string;
	  }
	| {
			readonly method: "data.call";
			readonly plugin: string;
			readonly name: string;
			readonly args: unknown;
	  }
	| SurfaceCall
	| PartCall;

export type CheckedCall =
	| { readonly ok: true; readonly call: ModCall }
	| {
			readonly ok: false;
			readonly reason: string;
			/** A typed reason a data call's page can show (mod-data.ts). */
			readonly code?: ModDataCode;
	  };

const refused = (reason: string): CheckedCall => ({ ok: false, reason });

function checkData(
	manifest: WebModManifest,
	method: "data.get" | "data.subscribe" | "data.unsubscribe" | "data.call",
	params: Record<string, unknown>,
): CheckedCall {
	if (!needs(manifest, "data.read"))
		return {
			ok: false,
			reason: 'this mod did not ask for "data.read"',
			code: "no-capability",
		};
	const plugin = typeof params.plugin === "string" ? params.plugin : "";
	if (!manifest.data.includes(plugin))
		return {
			ok: false,
			reason: `this mod does not list ${JSON.stringify(plugin.slice(0, 40))} in its data`,
			code: "plugin-not-listed",
		};
	const bad = (reason: string): CheckedCall => ({
		ok: false,
		reason,
		code: "bad-request",
	});
	if (method === "data.call") {
		if (typeof params.name !== "string" || !DATA_NAME.test(params.name))
			return bad("name must be a short handler name (letters, digits, . - _)");
		let size = 0;
		try {
			size = JSON.stringify(params.args ?? null)?.length ?? 0;
		} catch {
			return bad("args must be JSON");
		}
		if (size > MOD_DATA_LIMITS.maxArgsBytes)
			return bad("args are larger than 64 KB");
		return {
			ok: true,
			call: { method, plugin, name: params.name, args: params.args ?? null },
		};
	}
	if (typeof params.key !== "string" || !DATA_NAME.test(params.key))
		return bad("key must be a short name (letters, digits, . - _)");
	return { ok: true, call: { method, plugin, key: params.key } };
}
const needs = (
	manifest: WebModManifest,
	capability: WebModManifest["capabilities"][number],
) => manifest.capabilities.includes(capability);
const plainText = (value: unknown, max: number) =>
	typeof value === "string" && value.length <= max ? value : null;

/** Header names a mod may set on its own requests (never cookies or auth of the app). */
const SAFE_HEADER = /^(accept|content-type|authorization|x-[a-z0-9-]+)$/i;

function checkFetch(
	manifest: WebModManifest,
	params: Record<string, unknown>,
): CheckedCall {
	if (!needs(manifest, "net")) return refused('this mod did not ask for "net"');
	let url: URL;
	try {
		url = new URL(String(params.url ?? ""));
	} catch {
		return refused("not a web address");
	}
	if (url.protocol !== "https:") return refused("only https addresses");
	if (url.username || url.password)
		return refused("no credentials in the address");
	const host = url.hostname.toLowerCase();
	if (!manifest.net.includes(host))
		return refused(`${host} is not in this mod's list of sites`);
	const httpMethod = params.method === "POST" ? "POST" : "GET";
	const headers: Record<string, string> = {};
	const raw =
		params.headers && typeof params.headers === "object"
			? (params.headers as Record<string, unknown>)
			: {};
	for (const [name, value] of Object.entries(raw))
		if (
			SAFE_HEADER.test(name) &&
			typeof value === "string" &&
			value.length < 4000
		)
			headers[name] = value;
	const body =
		params.body === undefined ? null : plainText(params.body, MAX_BODY);
	if (params.body !== undefined && body === null)
		return refused("the body is too large");
	return {
		ok: true,
		call: {
			method: "net.fetch",
			url: url.toString(),
			host,
			httpMethod,
			headers,
			body,
		},
	};
}

export function checkModCall(
	manifest: WebModManifest,
	method: string,
	params: Record<string, unknown>,
): CheckedCall {
	switch (method) {
		case "chat.read":
			return needs(manifest, "chat.read")
				? { ok: true, call: { method } }
				: refused('this mod did not ask for "chat.read"');
		case "composer.insert": {
			if (!needs(manifest, "composer.insert"))
				return refused('this mod did not ask for "composer.insert"');
			const text = plainText(params.text, MAX_INSERT);
			return text === null
				? refused("text must be a string")
				: { ok: true, call: { method, text } };
		}
		case "chat.send": {
			if (!needs(manifest, "chat.send"))
				return refused('this mod did not ask for "chat.send"');
			const text = plainText(params.text, MAX_SEND);
			return text?.trim()
				? { ok: true, call: { method, text } }
				: refused("text must be a short, non-empty string");
		}
		case "storage.get":
		case "storage.remove":
		case "storage.set": {
			if (!needs(manifest, "storage"))
				return refused('this mod did not ask for "storage"');
			const key = plainText(params.key, MAX_KEY);
			if (!key) return refused("key must be a short string");
			if (method !== "storage.set") return { ok: true, call: { method, key } };
			const value = plainText(params.value, MAX_STORED);
			return value === null
				? refused("value must be a string under 64 KB")
				: { ok: true, call: { method, key, value } };
		}
		case "net.fetch":
			return checkFetch(manifest, params);
		case "data.get":
		case "data.subscribe":
		case "data.unsubscribe":
		case "data.call":
			return checkData(manifest, method, params);
		case "status.set": {
			const slot = manifest.slots.find(
				(candidate) =>
					candidate.type === "status.item" && candidate.id === params.slot,
			);
			if (!slot) return refused("no status item with that id in this mod");
			const text = typeof params.text === "string" ? params.text : "";
			return {
				ok: true,
				call: {
					method,
					slot: slot.id,
					text: text.replace(/\s+/g, " ").trim().slice(0, MAX_STATUS),
				},
			};
		}
		default:
			return SURFACE_METHODS.has(method)
				? checkSurfaceCall(manifest, method, params)
				: checkPartCall(manifest, method, params);
	}
}

export type ModCrash = { readonly at: number; readonly phase: "load" | "run" };
const RUN_CRASH_WINDOW_MS = 60_000;
const RUN_CRASHES_TO_REVERT = 3;

/**
 * A crash while loading goes back to the last working version at once; a
 * running mod goes back after its third crash within a minute. One stray
 * error does not undo the person's work.
 */
export function modCrashDecision(
	crashes: readonly ModCrash[],
	now: number,
): "revert" | "keep" {
	const last = crashes.at(-1);
	if (last?.phase === "load") return "revert";
	const recent = crashes.filter(
		(crash) => crash.phase === "run" && now - crash.at < RUN_CRASH_WINDOW_MS,
	);
	return recent.length >= RUN_CRASHES_TO_REVERT ? "revert" : "keep";
}
