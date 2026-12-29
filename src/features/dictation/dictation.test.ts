import { describe, expect, it } from "vitest";
import { dictationWords, withNamesSpelled } from "./dictation-words";
import { createDownsampler } from "./downsample";
import {
	applyRecognizerEvent,
	EMPTY_TRANSCRIPT,
	transcriptText,
} from "./live-transcript";
import { spokenLanguageFor } from "./speech-model-files";
import { draftWithSpoken, splitDraftAt } from "./spoken-draft";

describe("spoken text in the draft", () => {
	it("goes in at the caret with spaces around it", () => {
		const around = splitDraftAt("Fix this now", 8);
		expect(around).toEqual({ before: "Fix this", after: " now" });
		expect(draftWithSpoken(around, "failing test")).toEqual({
			text: "Fix this failing test now",
			caret: 21,
		});
	});
	it("leaves the draft as it was when nothing was said", () => {
		expect(draftWithSpoken(splitDraftAt("Hello", 99), "").text).toBe("Hello");
	});
});

describe("live transcript", () => {
	it("replaces open words and keeps settled ones", () => {
		const events = [
			{ type: "partial", open: [{ text: "Fix" }], tail: [{ text: "a" }] },
			{ type: "partial", open: [{ text: "Fix" }], tail: [{ text: "the" }] },
			{ type: "commit", words: [{ text: "Fix" }, { text: "the" }] },
			{ type: "partial", open: [{ text: "test" }], tail: [] },
			{ type: "commit", words: [{ text: "test" }, { text: ".", join: true }] },
		] as const;
		expect(
			transcriptText(events.reduce(applyRecognizerEvent, EMPTY_TRANSCRIPT)),
		).toBe("Fix the test.");
	});
});

describe("downsampling", () => {
	it.each([48_000, 44_100, 16_000])(
		"turns one second at %i Hz into one second at 16 kHz, whatever the chunks",
		(rate) => {
			const downsample = createDownsampler(rate);
			let samples = 0;
			for (let sent = 0; sent < rate; sent += 128) {
				const chunk = new Float32Array(Math.min(128, rate - sent)).fill(0.5);
				const output = downsample(chunk);
				samples += output.length;
				for (const value of output) expect(value).toBeCloseTo(0.5);
			}
			expect(Math.abs(samples - 16_000)).toBeLessThanOrEqual(1);
		},
	);
});

it("puts the project's names before the common words and stays in the limit", () => {
	const names = Array.from({ length: 20 }, (_, index) => `name-${index}`);
	const words = dictationWords([...names, " ", "Codex"]).split(", ");
	expect(words.slice(0, 20)).toEqual(names);
	expect(words).toHaveLength(32);
	expect(words.filter((word) => word === "Codex")).toHaveLength(1);
});

it("listens in the browser's language when the model has it, else English", () => {
	expect(spokenLanguageFor("es-MX")).toBe("es");
	expect(spokenLanguageFor("de-DE")).toBe("en");
});

it("spells listed names as listed, and leaves other words alone", () => {
	const words = dictationWords(["Storefront"]);
	expect(
		withNamesSpelled(
			"Rebase storefront, then ask claude code and codex.",
			words,
		),
	).toBe("Rebase Storefront, then ask Claude Code and Codex.");
	expect(withNamesSpelled("rapid zodiac next.jsx", words)).toBe(
		"rapid zodiac next.jsx",
	);
});
