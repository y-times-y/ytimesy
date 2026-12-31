import type { VirtualItem, Virtualizer } from "@tanstack/react-virtual";
import { renderToString } from "react-dom/server";
import { expect, it } from "vitest";
import {
	keepRowsAboveInPlace,
	MOUNTED_END_ROWS,
	opensPainted,
	rowAwayFromView,
	shouldFollowEnd,
	type TranscriptEntry,
	VirtualTranscript,
} from "./virtual-transcript";

const entries = (count: number): TranscriptEntry[] =>
	Array.from({ length: count }, (_, index) => ({
		key: `row-${index}`,
		kind: index % 2 ? "agentMessage" : "userMessage",
		follows: index ? (index % 2 ? "userMessage" : "agentMessage") : undefined,
		estimate: 50,
		content: <p>message {index}</p>,
	}));

it("paints the newest rows, with room for the older ones above them", () => {
	const html = renderToString(<VirtualTranscript entries={entries(100)} />);
	const keys = [...html.matchAll(/data-key="(row-\d+)"/g)].map(
		(match) => match[1],
	);
	expect(keys).toHaveLength(MOUNTED_END_ROWS);
	expect(keys[0]).toBe(`row-${100 - MOUNTED_END_ROWS}`);
	expect(keys.at(-1)).toBe("row-99");
	// The rows not mounted keep their estimated room, so the end paints in place.
	expect(html).toContain(`height:${(100 - MOUNTED_END_ROWS) * 50}px`);
	// Spacing that depends on the row above holds without that row mounted.
	expect(html).toContain(
		'data-key="row-61" data-kind="agentMessage" data-follows="userMessage"',
	);
});

it("paints every row of a short transcript, and a fixed first row above them", () => {
	const html = renderToString(
		<VirtualTranscript
			entries={entries(3)}
			first={{ kind: "older", height: 28, content: null }}
		/>,
	);
	expect(html.match(/data-key="row-/g)).toHaveLength(3);
	expect(html).toContain('data-kind="older"');
	expect(html).not.toContain("height:");
});

it("paints every row laid out, each keeping its estimated room for when it is skipped later", () => {
	const html = renderToString(<VirtualTranscript entries={entries(3)} />);
	// Rows away from the view are skipped only once hydrated.
	expect(html).not.toContain("data-skip-offscreen");
	expect(html.match(/contain-intrinsic-size:auto 50px/g)).toHaveLength(3);
});

it("keeps the row being read in place as rows above it change, whichever way the reader scrolls", () => {
	const list = {
		scrollOffset: 1_000,
		scrollAdjustments: 0,
		scrollDirection: "backward",
		itemSizeCache: new Map([
			["above", 300],
			["spanning", 300],
		]),
	} as unknown as Virtualizer<HTMLOListElement, Element>;
	const item = (key: string, start: number, size: number): VirtualItem => ({
		key,
		index: 0,
		start,
		size,
		end: start + size,
		lane: 0,
	});
	// Measured again (a skipped row laid out as it nears the view): wholly above.
	expect(keepRowsAboveInPlace(item("above", 400, 300), 120, list)).toBe(true);
	// Measured again across the top of the view: it changes below the reader's line.
	expect(keepRowsAboveInPlace(item("spanning", 900, 300), 120, list)).toBe(
		false,
	);
	// First measured: its estimate held the room above the view.
	expect(keepRowsAboveInPlace(item("new", 900, 300), 120, list)).toBe(true);
	expect(keepRowsAboveInPlace(item("below", 1_200, 300), 120, list)).toBe(
		false,
	);
});

it("lets only rows well away from the view skip layout", () => {
	// A 900px view scrolled to 3000: rows within a view's height of it stay laid out.
	const row = (start: number, end: number) => ({ start, end });
	expect(rowAwayFromView(row(3_100, 3_400), 3_000, 900)).toBe(false);
	expect(rowAwayFromView(row(2_200, 2_400), 3_000, 900)).toBe(false);
	expect(rowAwayFromView(row(3_900, 4_700), 3_000, 900)).toBe(false);
	// Wholly beyond a view's height above or below.
	expect(rowAwayFromView(row(1_000, 2_000), 3_000, 900)).toBe(true);
	expect(rowAwayFromView(row(5_000, 5_300), 3_000, 900)).toBe(true);
	// Not yet measured: nothing skips, whatever the rows' places.
	expect(rowAwayFromView(row(9_000, 9_300), 0, 0)).toBe(false);
});

// The owner's report of 2026-12-14: the first message of a new chat showed
// only frames after Enter (the list that replaced the empty chat stayed
// unpainted until its height held for three frames; on a busy computer each
// frame is long).
it("paints a list that holds only what the person just sent and the working line at once, and waits to paint another chat's transcript", () => {
	const row = (kind: string) => ({ kind });
	const fresh = { hydrating: false, serverLayout: false };
	expect(opensPainted({ ...fresh, entries: [] })).toBe(true);
	expect(
		opensPainted({ ...fresh, entries: [row("userMessage"), row("working")] }),
	).toBe(true);
	// Another chat opened: its replies grow as they render, so it settles unseen first.
	expect(
		opensPainted({
			...fresh,
			entries: [row("userMessage"), row("agentMessage")],
		}),
	).toBe(false);
	// The server's rows are laid out already.
	expect(
		opensPainted({
			hydrating: false,
			serverLayout: true,
			entries: [row("userMessage"), row("agentMessage")],
		}),
	).toBe(true);
	expect(
		opensPainted({
			hydrating: true,
			serverLayout: false,
			entries: [row("agentMessage")],
		}),
	).toBe(true);
});
it("checks for upward movement before following an append, even before the scroll event", () => {
	const previousEnd = 14_600;
	const list = {
		scrollTop: previousEnd,
		scrollHeight: 15_050,
		clientHeight: 400,
	};
	expect(shouldFollowEnd(list, previousEnd, true)).toBe(true);
	list.scrollTop -= 2500;
	expect(shouldFollowEnd(list, previousEnd, true)).toBe(false);
	expect(shouldFollowEnd(list, list.scrollTop, false)).toBe(false);
	list.scrollTop = list.scrollHeight - list.clientHeight;
	expect(shouldFollowEnd(list, previousEnd, false)).toBe(true);
});
