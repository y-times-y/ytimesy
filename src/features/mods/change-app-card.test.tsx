import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ mods: undefined as object | undefined }));
vi.mock("./customization-flag", () => ({
	useCustomizationBridge: () => bridge.mods,
}));
vi.mock("./mod-host", () => ({ useAllMods: () => [] }));
vi.mock("./use-mod-changes", () => ({
	useModChanges: () => ({ off: new Set(), setOn: vi.fn(), add: vi.fn() }),
}));

import { CHANGE_EXAMPLES, ChangeAppCard, nextTick } from "./change-app-card";

const render = () =>
	renderToStaticMarkup(<ChangeAppCard onClose={() => undefined} />);

beforeEach(() => {
	bridge.mods = undefined;
});

it("lets the person ask for a change in the desktop app, with the looks as a start", () => {
	bridge.mods = {};
	const html = render();
	expect(html).toContain("This app changes when you ask");
	expect(html).toContain("Change it");
	expect(html).toContain("then keep asking");
	expect(html.match(/<img/g)).toHaveLength(7);
});

it("promises no change by asking on the web, where nothing could make it", () => {
	const html = render();
	expect(html).not.toContain("Change it");
	expect(html).not.toContain("changes when you ask");
	expect(html).toContain('href="/download"');
	expect(html.match(/<img/g)).toHaveLength(7);
});

it("types an example out, holds it, then starts the next", () => {
	const whole = CHANGE_EXAMPLES[0].length;
	expect(nextTick({ index: 0, length: 3, held: 0 }).length).toBe(4);
	expect(nextTick({ index: 0, length: whole, held: 0 }).held).toBe(1);
	const last = CHANGE_EXAMPLES.length - 1;
	expect(
		nextTick({
			index: last,
			length: CHANGE_EXAMPLES[last]?.length ?? 0,
			held: 999,
		}),
	).toEqual({ index: 0, length: 1, held: 0 });
});
