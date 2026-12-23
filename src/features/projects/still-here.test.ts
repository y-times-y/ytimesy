import { expect, it } from "vitest";
import { stillHere } from "./still-here";

it("is true until the person opens another page, and again once they are back", () => {
	let path = "/";
	const here = stillHere(() => path);
	expect(here()).toBe(true);
	path = "/thread/1";
	expect(here()).toBe(false);
	path = "/";
	expect(here()).toBe(true);
});
