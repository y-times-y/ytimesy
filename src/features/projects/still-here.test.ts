import { expect, it } from "vitest";
import { noteChatOpened, stillHere } from "./still-here";

it("a new chat started while a project is being added still takes the project", () => {
	let path = "/";
	const here = stillHere(() => path);
	expect(here()).toBe(true);
	path = "/thread/1";
	expect(here()).toBe(true);
});

it("a chat the person opened meanwhile stays open", () => {
	const here = stillHere(() => "/");
	noteChatOpened();
	expect(here()).toBe(false);
	// The next project starts from there.
	expect(stillHere(() => "/thread/1")()).toBe(true);
});

it("so does a page they opened meanwhile", () => {
	let path = "/";
	const here = stillHere(() => path);
	path = "/memory";
	expect(here()).toBe(false);
	// Added from a page of its own: that page is where they are.
	expect(stillHere(() => "/projects/new")()).toBe(true);
});
