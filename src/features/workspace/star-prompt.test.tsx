import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { StarPromptCard } from "./star-prompt-card";

const render = (state: "ask" | "starring" | "thanks") =>
	renderToStaticMarkup(
		<StarPromptCard state={state} onStar={vi.fn()} onDismiss={vi.fn()} />,
	);

it("asks in one line with Star on GitHub, Not now and a close button", () => {
	const html = render("ask");
	expect(html).toContain("Enjoying ytimesy? Star it on GitHub");
	expect(html).toContain("Star on GitHub");
	expect(html).toContain("Not now");
	expect(html).toContain('aria-label="Close"');
	expect(html).not.toMatch(/<p[^>]*>[^<]{120,}/);
});

it("thanks after a star, with no buttons left", () => {
	const html = render("thanks");
	expect(html).toContain("Thanks for the star!");
	expect(html).not.toContain("Not now");
	expect(html).not.toContain("Star on GitHub");
});

it("is a plain link to the repository when the login cannot star", () => {
	const html = renderToStaticMarkup(
		<StarPromptCard
			state="ask"
			href="https://github.com/y-times-y/ytimesy"
			onStar={vi.fn()}
			onDismiss={vi.fn()}
		/>,
	);
	expect(html).toMatch(
		/<a[^>]*href="https:\/\/github.com\/y-times-y\/ytimesy"[^>]*target="_blank"[^>]*>Star on GitHub/,
	);
});

it("holds the buttons while starring", () => {
	expect(render("starring")).toMatch(/disabled=""/);
});

it("sits at the top, away from the message box and its Stop and Send", () => {
	const html = render("ask");
	expect(html).toMatch(/fixed right-4 top-14/);
	expect(html).not.toMatch(/bottom-\d/);
});

it("is built from the app's theme tokens, at the right, inside a 16 px margin", () => {
	const html = render("ask");
	expect(html).toContain("bg-background");
	expect(html).toContain("right-4");
	expect(html).toContain("calc(100vw-2rem)");
	expect(html).not.toMatch(/#[0-9a-f]{3,6}\b/i);
	expect(html).toContain("motion-reduce:animate-none");
});
