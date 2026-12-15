import { describe, expect, it } from "vitest";
import { checkModCall } from "./mod-bridge-protocol";
import { MOD_API_VERSION, parseModManifest } from "./mod-manifest";
import {
	checkPartCall,
	choosePartDrawers,
	PART_BUILTIN,
	parsePartChoices,
	partKeysOf,
	partLabel,
} from "./mod-parts";
import { loadMod, placeModSlots } from "./mod-registry";

const manifest = (slots: unknown[], extra: Record<string, unknown> = {}) => ({
	id: "tidy",
	name: "Tidy",
	version: "1.0.0",
	api: 2,
	capabilities: ["threads.read", "files.read"],
	slots,
	...extra,
});

describe("part slots in mod.json", () => {
	it("speaks api 2", () => {
		expect(MOD_API_VERSION).toBe(2);
	});

	it("accepts each part with what it needs", () => {
		const parsed = parseModManifest(
			manifest([
				{
					type: "part",
					id: "list",
					title: "Tidy list",
					part: "thread-list",
					entry: "list.html",
				},
				{
					type: "part",
					id: "csv",
					title: "Table",
					part: "file-viewer",
					extensions: ["CSV", ".tsv"],
					entry: "table.html",
				},
				{
					type: "part",
					id: "mermaid",
					title: "Diagram",
					part: "code-block",
					languages: ["mermaid"],
					entry: "diagram.html",
					mode: "decorate",
				},
				{
					type: "part",
					id: "home",
					title: "Start",
					part: "new-thread",
					entry: "home.html",
				},
				{
					type: "part",
					id: "diff",
					title: "Diff",
					part: "diff",
					entry: "diff.html",
				},
			]),
		);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok || parsed.manifest.kind !== "mod") return;
		expect(parsed.manifest.slots[1]).toMatchObject({
			part: "file-viewer",
			extensions: ["csv", "tsv"],
			mode: "replace",
		});
		expect(parsed.manifest.slots[2]).toMatchObject({ mode: "decorate" });
	});

	it("names each problem: an unknown part, a missing capability, no extensions, api 1, the composer", () => {
		const problems = (slot: Record<string, unknown>, extra = {}) => {
			const parsed = parseModManifest(
				manifest(
					[{ type: "part", id: "p", title: "P", entry: "p.html", ...slot }],
					{
						capabilities: [],
						...extra,
					},
				),
			);
			return parsed.ok ? [] : parsed.problems.join("\n");
		};
		expect(problems({ part: "composer" })).toMatch(
			/composer can't be replaced/,
		);
		expect(problems({ part: "nav" })).toMatch(/unknown part/);
		expect(problems({ part: "thread-list" })).toMatch(/threads\.read/);
		expect(problems({ part: "file-viewer", extensions: ["csv"] })).toMatch(
			/files\.read/,
		);
		expect(
			problems(
				{ part: "file-viewer", extensions: [] },
				{ capabilities: ["files.read"] },
			),
		).toMatch(/extensions/);
		expect(problems({ part: "code-block" })).toMatch(/languages/);
		expect(problems({ part: "new-thread", mode: "around" })).toMatch(/mode/);
		expect(problems({ part: "new-thread" }, { api: 1 })).toMatch(/api 2/);
	});
});

function placed(
	folder: string,
	slots: unknown[],
	capabilities = ["threads.read", "files.read"],
) {
	const files: Record<string, string> = {
		"mod.json": JSON.stringify(manifest(slots, { id: folder, capabilities })),
	};
	for (const slot of slots as { entry: string }[])
		files[slot.entry] = "<p>x</p>";
	return loadMod({ folder, files });
}

describe("which mod draws each part", () => {
	const tidy = placed("tidy", [
		{
			type: "part",
			id: "list",
			title: "Tidy",
			part: "thread-list",
			entry: "l.html",
		},
		{
			type: "part",
			id: "csv",
			title: "Table",
			part: "file-viewer",
			extensions: ["csv"],
			entry: "t.html",
		},
	]);
	const calm = placed("calm", [
		{
			type: "part",
			id: "list",
			title: "Calm",
			part: "thread-list",
			entry: "l.html",
		},
	]);
	const slots = placeModSlots(
		[tidy, calm].filter((mod) => mod !== null),
		{
			safeMode: false,
			off: new Set(),
		},
	);

	it("lists every part key a placed slot offers", () => {
		expect(slots.parts.map((part) => part.key)).toEqual([
			"calm:list",
			"tidy:list",
			"tidy:csv",
		]);
		expect(partKeysOf(slots.parts[2]!.slot)).toEqual(["file-viewer:csv"]);
		expect(partLabel("file-viewer:csv")).toBe("Viewer for .csv files");
	});

	it("draws with the first mod when the person has not picked, their pick when they have, and none for Built-in", () => {
		expect(choosePartDrawers(slots.parts, {}).get("thread-list")?.key).toBe(
			"calm:list",
		);
		expect(
			choosePartDrawers(slots.parts, { "thread-list": "tidy:list" }).get(
				"thread-list",
			)?.key,
		).toBe("tidy:list");
		expect(
			choosePartDrawers(slots.parts, { "thread-list": PART_BUILTIN }).has(
				"thread-list",
			),
		).toBe(false);
		// A pick of a mod that is gone falls back to the first one.
		expect(
			choosePartDrawers(slots.parts, { "thread-list": "gone:list" }).get(
				"thread-list",
			)?.key,
		).toBe("calm:list");
		expect(choosePartDrawers(slots.parts, {}).get("file-viewer:csv")?.key).toBe(
			"tidy:csv",
		);
	});

	it("safe mode places no part at all", () => {
		expect(
			placeModSlots(
				[tidy, calm].filter((mod) => mod !== null),
				{
					safeMode: true,
					off: new Set(),
				},
			).parts,
		).toEqual([]);
	});

	it("reads stored choices, dropping anything malformed", () => {
		expect(
			parsePartChoices({
				"thread-list": "tidy:list",
				"file-viewer:csv": "builtin",
				"bad key": "x:y",
				diff: 3,
				"code-block:mermaid": "not a key",
			}),
		).toEqual({ "thread-list": "tidy:list", "file-viewer:csv": "builtin" });
		expect(parsePartChoices("nope")).toEqual({});
	});
});

describe("what a part's frame may ask the app", () => {
	const parsed = parseModManifest(
		manifest([
			{
				type: "part",
				id: "list",
				title: "L",
				part: "thread-list",
				entry: "l.html",
			},
		]),
	);
	if (!parsed.ok || parsed.manifest.kind !== "mod")
		throw new Error("bad fixture");
	const withThreads = parsed.manifest;
	const without = { ...withThreads, capabilities: [] as const };

	it("opens a thread or a file only through the app, with the capability", () => {
		expect(checkPartCall(withThreads, "app.openThread", { id: "c1" })).toEqual({
			ok: true,
			call: { method: "app.openThread", id: "c1" },
		});
		expect(checkPartCall(without, "app.openThread", { id: "c1" }).ok).toBe(
			false,
		);
		expect(
			checkPartCall(withThreads, "app.openFile", { path: "a/b.csv" }),
		).toEqual({
			ok: true,
			call: { method: "app.openFile", path: "a/b.csv" },
		});
		expect(checkPartCall(without, "app.openFile", { path: "a.csv" }).ok).toBe(
			false,
		);
		expect(checkPartCall(withThreads, "app.openThread", { id: 5 }).ok).toBe(
			false,
		);
		expect(checkPartCall(withThreads, "threads.list", {}).ok).toBe(true);
		expect(checkPartCall(without, "threads.list", {}).ok).toBe(false);
	});

	it("goes through the one call check every mod call does", () => {
		expect(checkModCall(withThreads, "app.openThread", { id: "c1" }).ok).toBe(
			true,
		);
		expect(checkModCall(withThreads, "app.deleteEverything", {}).ok).toBe(
			false,
		);
	});
});
