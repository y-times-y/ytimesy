import { expect, it } from "vitest";
import {
	DIAGNOSTIC_BOOT_SCRIPT,
	STATIC_TRANSCRIPT_ROWS,
	staticTranscriptRows,
} from "./diagnostic-switches";

it("keeps only the newest rows when the static transcript is on", () => {
	const rows = Array.from({ length: 100 }, (_, index) => index);
	expect(staticTranscriptRows(rows, true)).toHaveLength(STATIC_TRANSCRIPT_ROWS);
	expect(staticTranscriptRows(rows, true).at(-1)).toBe(99);
	expect(staticTranscriptRows(rows, false)).toBe(rows);
});

it("the boot script turns saved and asked-for switches into html attributes", () => {
	const attributes = new Map<string, string>();
	const store = new Map<string, string>([["ytimesy-diagnostic-nolive", "1"]]);
	const run = new Function(
		"location",
		"localStorage",
		"document",
		"URLSearchParams",
		DIAGNOSTIC_BOOT_SCRIPT,
	);
	run(
		{ search: "?lite=1" },
		{
			getItem: (key: string) => store.get(key) ?? null,
			setItem: (key: string, value: string) => store.set(key, value),
			removeItem: (key: string) => store.delete(key),
		},
		{
			documentElement: {
				setAttribute: (k: string, v: string) => attributes.set(k, v),
			},
		},
		URLSearchParams,
	);
	expect([...attributes.keys()].sort()).toEqual(["data-lite", "data-nolive"]);
	expect(store.get("ytimesy-diagnostic-lite")).toBe("1");
});

it("the boot script marks a probe page (?probe=1) for this load only, saving nothing", () => {
	const attributes = new Map<string, string>();
	const saved: string[] = [];
	const run = new Function(
		"location",
		"localStorage",
		"document",
		"URLSearchParams",
		DIAGNOSTIC_BOOT_SCRIPT,
	);
	run(
		{ search: "?probe=1" },
		{
			getItem: () => null,
			setItem: (key: string) => saved.push(key),
			removeItem: () => undefined,
		},
		{
			documentElement: {
				setAttribute: (k: string, v: string) => attributes.set(k, v),
			},
		},
		URLSearchParams,
	);
	expect([...attributes.keys()]).toEqual(["data-probe"]);
	expect(saved).toEqual([]);
});
