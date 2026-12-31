import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { waitUntil } from "../mods";

const context = inject("e2e");

// A long reply filled the window's memory while it was written: every word that
// faded in kept its own element and its finished animation until the end.

const PART =
	"The **cart** rounds twice in `cart.ts`, see [the helper](src/money.ts:12), so the total is off by one cent.\n\n- One rounding, at the end\n- A test for three items\n\n";

type Look = {
	/** Words with an element of their own, in the first paragraph and in all. */
	first: number;
	all: number;
	animations: number;
	letters: number;
	writing: boolean;
	/** The first paragraph's height and text: neither changes once it is written. */
	height: number;
	text: string;
};

test("a long reply lets go of its finished words while it is written, and nothing moves", () =>
	journey(
		context,
		"long-reply-stays-light",
		async (app) => {
			await app.addProjectFromFolder();
			app.model.script = (request) =>
				request.lastUser.includes("Write a lot")
					? { text: PART.repeat(30), letters: 14 }
					: undefined;
			await app.startChat("Write a lot");
			const look = () =>
				app.c.eval<Look | null>(
					`(() => {
						const reply = document.querySelector('[data-role="assistant"] .session-markdown');
						const first = reply?.querySelector("p");
						if (!first) return null;
						return {
							first: first.querySelectorAll("[data-sd-animate]").length,
							all: reply.querySelectorAll("[data-sd-animate]").length,
							animations: document.getAnimations().length,
							letters: reply.textContent.length,
							writing: Boolean(reply.closest("[data-streaming]")),
							height: first.getBoundingClientRect().height,
							text: first.textContent,
						};
					})()`,
					false,
				);
			// Written to its last word, each still an element of its own.
			let written: Look | null = null;
			await waitUntil(async () => {
				written = await look();
				return Boolean(written?.text.endsWith("one cent.") && written.first);
			}, "the first paragraph");
			let later: Look | null = null;
			await waitUntil(async () => {
				later = await look();
				return (later?.letters ?? 0) > 2_500;
			}, "most of the reply");
			expect(later).toMatchObject({ writing: true, first: 0 });
			const { height, text } = written as unknown as Look;
			expect(later).toMatchObject({ height, text });
			// Some 450 words by now; the newest still fade.
			const { all, animations } = later as unknown as Look;
			expect(all).toBeGreaterThan(0);
			expect(all).toBeLessThan(200);
			expect(animations).toBeLessThan(250);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`!document.querySelector('[data-role="assistant"][data-streaming]') && document.querySelectorAll('[data-role="assistant"] .session-markdown li').length === 60`,
						false,
					),
				"the whole reply",
			);
			expect((await look())?.all).toBe(0);
		},
		{ repos: ["shop-app"] },
	));
