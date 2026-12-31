import { expect, it } from "vitest";
import {
	HERE_COUNTS_MS,
	hereFrame,
	PAGE_RINGS_MS,
	pageRings,
	parseHere,
	parsePhones,
	phonesFrame,
	phonesRing,
} from "./person-presence";
import { USER_HUB_HIDDEN } from "./user-hub";

const both = { needsYou: true, finished: true };
const here = { ...both, chatId: "a", agoMs: 1_000 };

it("the frames carry only the thread and the switches, and anything else is refused", () => {
	const said = { chatId: "a", needsYou: true, finished: false };
	expect(parseHere(hereFrame(said))).toEqual(said);
	expect(parseHere(USER_HUB_HIDDEN)).toBeNull();
	expect(parseHere("here:{")).toBeNull();
	expect(parseHere(`here:{"chatId":4,"needsYou":true}`)).toBeNull();
	expect(parsePhones(phonesFrame(both))).toEqual(both);
	expect(parsePhones(`{"type":"state","chats":{}}`)).toBeNull();
	expect(parsePhones("pong")).toBeNull();
});

it("the phones are quiet while the computer in use rings, and about the thread in front of them", () => {
	const ring = (value: Parameters<typeof phonesRing>[0]["here"]) =>
		phonesRing({ here: value, chatId: "a", setting: "finished" });
	expect(ring(null)).toBe(true);
	expect(ring({ ...here, chatId: "b" })).toBe(false);
	expect(ring({ ...here, agoMs: HERE_COUNTS_MS })).toBe(true);
	// The computer may not notify: the phone does.
	expect(ring({ ...here, chatId: "b", finished: false })).toBe(true);
	// But not about what they are looking at.
	expect(ring({ ...here, finished: false })).toBe(false);
});

it("at any moment at least one of them rings", () => {
	for (let ago = 0; ago <= 2 * PAGE_RINGS_MS; ago += 1_000) {
		const phone = phonesRing({
			here: { ...here, chatId: null, agoMs: ago },
			chatId: "a",
			setting: "finished",
		});
		const page = pageRings({
			phones: both,
			saidAt: 0,
			setting: "finished",
			now: ago,
		});
		expect(phone || page).toBe(true);
		if (ago < HERE_COUNTS_MS || ago >= PAGE_RINGS_MS)
			expect(phone && page).toBe(false);
	}
});

it("a computer rings as before without a phone that wants it", () => {
	const page = (phones: typeof both | null) =>
		pageRings({ phones, saidAt: null, setting: "finished", now: 1 });
	expect(page(null)).toBe(true);
	expect(page({ needsYou: true, finished: false })).toBe(true);
	expect(page(both)).toBe(false);
});
