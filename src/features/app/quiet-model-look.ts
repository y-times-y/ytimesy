/**
 * The open chat's model as the composer shows it against the one the chat
 * holds, noted by the chat view on each render and read by the quiet-failure
 * watch once a second (quiet-failure-page.ts). Nothing here leaves the page:
 * only whether they differ is reported, never the ids.
 */
export type ModelLook = {
	readonly chatId: string;
	readonly mismatched: boolean;
};

let latest: ModelLook | null = null;

export function noteModelLook(look: ModelLook | null) {
	latest = look;
}

export function currentModelLook() {
	return latest;
}
