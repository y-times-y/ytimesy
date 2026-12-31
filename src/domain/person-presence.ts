import { z } from "zod";
import type { NoticeSettings } from "./thread-notices";

/**
 * Where the person is, so a thread's end rings on one device: the computer
 * they used last, or else their phone. A page they are at says so over its hub
 * socket, at most about once a minute; the server rings the phones only when
 * nobody said so lately, and the page stays quiet only when the phones ring.
 */
export type Here = NoticeSettings & {
	/** The thread in front of them, if any: nothing rings about it anywhere. */
	readonly chatId: string | null;
};

const HERE = "here:";
const hereSchema = z.object({
	chatId: z.string().min(1).max(100).nullable(),
	needsYou: z.boolean(),
	finished: z.boolean(),
});

export const hereFrame = ({ chatId, needsYou, finished }: Here) =>
	`${HERE}${JSON.stringify({ chatId, needsYou, finished })}`;

/** A page's frame, or null for anything else. */
export function parseHere(frame: string): Here | null {
	if (!frame.startsWith(HERE) || frame.length > 300) return null;
	try {
		return hereSchema.parse(JSON.parse(frame.slice(HERE.length)));
	} catch {
		return null;
	}
}

/** What the person's phones ring for: the hub's answer to a frame. */
export const phonesFrame = ({ needsYou, finished }: NoticeSettings) =>
	JSON.stringify({ type: "phones", needsYou, finished });

export function parsePhones(frame: unknown): NoticeSettings | null {
	if (typeof frame !== "string" || !frame.startsWith("{")) return null;
	try {
		const value = JSON.parse(frame) as Record<string, unknown> | null;
		return value?.type === "phones"
			? {
					needsYou: value.needsYou === true,
					finished: value.finished === true,
				}
			: null;
	} catch {
		return null;
	}
}

/** Without a key, a click or a move for this long, nobody is at the computer. */
export const AT_COMPUTER_MS = 60_000;
/** How often a page says it again. */
export const HERE_EVERY_MS = 60_000;
/** How long the server believes it: two frames may be late. */
export const HERE_COUNTS_MS = 150_000;
/** A page gives up its ring a little later: at the edge both ring, never neither. */
export const PAGE_RINGS_MS = HERE_COUNTS_MS + 20_000;

/** Whether the phones ring for a thread's end. */
export function phonesRing(input: {
	readonly here: (Here & { readonly agoMs: number }) | null;
	readonly chatId: string;
	readonly setting: keyof NoticeSettings;
}): boolean {
	const { here } = input;
	if (!here || here.agoMs >= HERE_COUNTS_MS) return true;
	return here.chatId !== input.chatId && !here[input.setting];
}

/** Whether this computer's page rings: always, unless the phones do. */
export function pageRings(input: {
	/** What the phones ring for; null: no phone, or not known. */
	readonly phones: NoticeSettings | null;
	/** When a page of this computer last said the person is here. */
	readonly saidAt: number | null;
	readonly setting: keyof NoticeSettings;
	readonly now: number;
}): boolean {
	if (!input.phones?.[input.setting]) return true;
	return input.saidAt !== null && input.now - input.saidAt < PAGE_RINGS_MS;
}
