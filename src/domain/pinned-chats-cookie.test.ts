import { describe, expect, it } from "vitest";
import {
	mayBePinned,
	savedPinsCookie,
	savedPinsFromCookies,
} from "./pinned-chats-cookie";

const A = "5e04a033-514e-4f23-af7d-39b8de9f3d0e";
const B = "1d926905-f821-46eb-aa63-aa4a86bfaced";
const read = (cookie: string) =>
	savedPinsFromCookies(`x=1; ${cookie.split(";")[0]}; y=2`);

describe("the pinned threads' cookie", () => {
	it("tells the server which threads may be pinned", () => {
		const pins = read(savedPinsCookie([A]));
		expect(mayBePinned(pins, A)).toBe(true);
		expect(mayBePinned(pins, B)).toBe(false);
	});
	it("no pins is an answer; no cookie is not", () => {
		expect(mayBePinned(read(savedPinsCookie([])), A)).toBe(false);
		expect(mayBePinned(savedPinsFromCookies("x=1"), A)).toBe(true);
		expect(mayBePinned(savedPinsFromCookies(null), A)).toBe(true);
	});
	it("says nothing when it cannot hold every pin", () => {
		const many = Array.from({ length: 41 }, (_, i) => `${1000 + i}-chat`);
		expect(savedPinsCookie(many)).toContain("max-age=0");
		expect(read(savedPinsCookie(many))).toBeNull();
		expect(read(savedPinsCookie(["a b"]))).toBeNull();
		expect(savedPinsFromCookies("ytimesy-pins=<script>")).toBeNull();
	});
});
