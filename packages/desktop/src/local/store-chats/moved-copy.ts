import { isDeepStrictEqual } from "node:util";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";

type Item = SessionItem & { readonly background?: unknown };

/** An item as it is stored: no undefined fields, and the order of its keys means nothing. */
const plain = (item: unknown) => JSON.parse(JSON.stringify(item)) as Item;
const withoutBackground = (item: Item) => {
	const { background: _background, ...rest } = item;
	return rest;
};

/**
 * A chat's cloud history against the copy this computer kept when it moved:
 * whether the cloud holds everything the copy has, the history to keep, and
 * whether the cloud added to it. A background command ran on this computer, so
 * how it went is this computer's to say: the move told the cloud only that it
 * was left behind.
 */
export function mergeMovedCopy(
	copy: readonly SessionItem[],
	cloud: readonly SessionItem[],
): {
	readonly holdsAll: boolean;
	readonly added: boolean;
	readonly items: readonly SessionItem[];
} {
	const here = new Map(copy.map((item) => [String(item.id), plain(item)]));
	let held = 0;
	const items = cloud.map((item) => {
		const mine = here.get(String(item.id));
		if (!mine) return item;
		const theirs = plain(item);
		if (isDeepStrictEqual(mine, theirs)) {
			held += 1;
			return item;
		}
		if (
			mine.background &&
			theirs.background &&
			isDeepStrictEqual(withoutBackground(mine), withoutBackground(theirs))
		) {
			held += 1;
			return { ...item, background: mine.background } as SessionItem;
		}
		return item;
	});
	return {
		// An id twice on either side cannot be matched one to one: not proven.
		holdsAll: held === copy.length && here.size === copy.length,
		added: cloud.length > held,
		items,
	};
}
