import { expect, it } from "vitest";
import { wakesOnOpen } from "./wake-on-open";

const now = Date.parse("2026-12-29T06:03:00Z");
const old = {
	updatedAt: "2026-11-28T00:14:00Z",
	now,
	running: false,
	onComputer: false,
	superAgent: false,
};

it("wakes the machine of a chat left for weeks, or for hours", () => {
	expect(wakesOnOpen(old)).toBe(true);
	expect(wakesOnOpen({ ...old, updatedAt: "2026-12-29T03:35:45Z" })).toBe(true);
});

it("leaves a chat used just now to the wake on typing", () => {
	expect(wakesOnOpen({ ...old, updatedAt: "2026-12-29T05:50:00Z" })).toBe(
		false,
	);
});

it("never for a running chat, one on a computer, the Super agent or an unknown time", () => {
	expect(wakesOnOpen({ ...old, running: true })).toBe(false);
	expect(wakesOnOpen({ ...old, onComputer: true })).toBe(false);
	expect(wakesOnOpen({ ...old, superAgent: true })).toBe(false);
	expect(wakesOnOpen({ ...old, updatedAt: null })).toBe(false);
});
