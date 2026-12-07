import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

/**
 * A canvas card must not move the transcript when its thumbnail mounts: the
 * thumbnail box has a fixed size whether it shows the icon (html not read
 * yet), the frame, or nothing, and the frame inside it is positioned out of
 * the flow. An inline html artifact reserves its height the same way.
 */
const css = (file: string) => readFileSync(join(__dirname, file), "utf8");
const rule = (source: string, selector: string) =>
	new RegExp(`${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`).exec(
		source,
	)?.[1] ?? "";

it("reserves the card's thumbnail box at a fixed width and height", () => {
	const box = rule(css("canvas.css"), ".canvas-card-thumb");
	expect(box).toMatch(/width:\s*112px/);
	expect(box).toMatch(/height:\s*70px/);
	expect(box).toMatch(/overflow:\s*hidden/);
	expect(box).toMatch(/flex:\s*none/);
});

it("takes the thumbnail frame out of the flow, so its load changes nothing around it", () => {
	const frame = rule(css("canvas.css"), ".canvas-card-thumb-frame");
	expect(frame).toMatch(/position:\s*absolute/);
});

it("gives an inline html artifact its height before the frame loads", () => {
	const block = readFileSync(
		join(__dirname, "../artifacts/artifact-block.tsx"),
		"utf8",
	);
	expect(block).toMatch(/artifact-frame-box[\s\S]{0,80}height:/);
});
