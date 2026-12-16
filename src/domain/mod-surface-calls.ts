import type { WebModManifest } from "./mod-manifest";

/**
 * The calls the API 2 surfaces add to the bridge (mod-bridge-protocol.ts).
 * A mod reaches only its own slots, and the thread list only with
 * "threads.read".
 */

export const THREAD_BADGE_TONES = [
	"neutral",
	"accent",
	"success",
	"warning",
	"danger",
] as const;
export type ThreadBadgeTone = (typeof THREAD_BADGE_TONES)[number];

export type SurfaceCall =
	| {
			readonly method: "badge.set";
			readonly slot: string;
			/** 0 clears the badge. */
			readonly count: number;
	  }
	| { readonly method: "threads.list" }
	| {
			readonly method: "threads.badge";
			readonly slot: string;
			readonly thread: string;
			/** Empty clears the badge. */
			readonly text: string;
			readonly tone: ThreadBadgeTone;
	  }
	| {
			readonly method: "overlay.show" | "overlay.hide";
			readonly slot: string;
	  };

export type CheckedSurfaceCall =
	| { readonly ok: true; readonly call: SurfaceCall }
	| { readonly ok: false; readonly reason: string };

export const SURFACE_METHODS: ReadonlySet<string> = new Set([
	"badge.set",
	"threads.list",
	"threads.badge",
	"overlay.show",
	"overlay.hide",
]);

const MAX_BADGE_TEXT = 16;
const MAX_COUNT = 9999;
const THREAD_ID = /^[\w:-]{1,100}$/;

const ownSlot = (
	manifest: WebModManifest,
	type: string,
	id: unknown,
): string | null =>
	manifest.slots.find((slot) => slot.type === type && slot.id === id)?.id ??
	null;

export function checkSurfaceCall(
	manifest: WebModManifest,
	method: string,
	params: Record<string, unknown>,
): CheckedSurfaceCall {
	switch (method) {
		case "badge.set": {
			const slot = ownSlot(manifest, "page", params.slot);
			if (!slot)
				return { ok: false, reason: "no page with that id in this mod" };
			const raw = params.count ?? 0;
			if (typeof raw !== "number" || !Number.isFinite(raw))
				return { ok: false, reason: "count must be a number" };
			return {
				ok: true,
				call: {
					method,
					slot,
					count: Math.max(0, Math.min(MAX_COUNT, Math.round(raw))),
				},
			};
		}
		case "threads.list":
			return manifest.capabilities.includes("threads.read")
				? { ok: true, call: { method } }
				: { ok: false, reason: 'this mod did not ask for "threads.read"' };
		case "threads.badge": {
			if (!manifest.capabilities.includes("threads.read"))
				return { ok: false, reason: 'this mod did not ask for "threads.read"' };
			const slot = ownSlot(manifest, "thread.badge", params.slot);
			if (!slot)
				return {
					ok: false,
					reason: "no thread badge with that id in this mod",
				};
			if (typeof params.thread !== "string" || !THREAD_ID.test(params.thread))
				return { ok: false, reason: "thread must be a thread's id" };
			const text =
				typeof params.text === "string"
					? params.text.replace(/\s+/g, " ").trim().slice(0, MAX_BADGE_TEXT)
					: "";
			const tone = (THREAD_BADGE_TONES as readonly unknown[]).includes(
				params.tone,
			)
				? (params.tone as ThreadBadgeTone)
				: "neutral";
			return {
				ok: true,
				call: { method, slot, thread: params.thread, text, tone },
			};
		}
		case "overlay.show":
		case "overlay.hide": {
			const slot = ownSlot(manifest, "overlay", params.slot);
			return slot
				? { ok: true, call: { method, slot } }
				: { ok: false, reason: "no overlay with that id in this mod" };
		}
		default:
			return { ok: false, reason: `${method} is not part of the mod API` };
	}
}
