import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { DISCORD_URL, GITHUB_URL } from "./community-links";

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		to,
		params,
		children,
		className,
	}: {
		to: string;
		params?: { path: string };
		children: unknown;
		className?: string;
	}) => (
		<a
			href={params ? to.replace("$path", params.path) : to}
			className={className}
		>
			{children as string}
		</a>
	),
}));

import { LandingPage } from "./front-page";
import { BASH_TEST } from "./landing-facts";
import { LANDING_HERO_END } from "./landing-first-paint";
import { LandingHeader } from "./landing-page";

it("shows the pitch, the benchmark, and sign-in, sign-up, terms, privacy and support", () => {
	const html = renderToStaticMarkup(<LandingPage />);
	const text = html.replace(/<[^>]+>/g, " ");
	expect(text).toContain(
		"A team of coding agents on the plan you already pay for",
	);
	expect(text).toContain("Terminal-Bench 4.0");
	const flat = text.replace(/\s+/g, " ");
	// A coding agent first; that the app changes when asked is its standout feature.
	const told = [
		"Our own harness for your Claude, ChatGPT or Grok plan. Use it on your Mac, in the cloud and from your phone.",
		"Our own harness. Your subscription.",
		"One tool for files: bash.",
		"Missing a feature? The app builds it.",
		"Or a whole new look.",
		"Turn it into a manga page",
		"Flip to Cloud. Close your laptop.",
		"No server to rent",
		"Every project gets its own bot.",
		"Give it your first task.",
	].map((words) => flat.indexOf(words));
	expect(told).not.toContain(-1);
	expect(told).toEqual([...told].sort((a, b) => a - b));
	// The sections stand on their own: no animated scene behind any of them.
	expect(html).not.toContain("world-scene");
	// The bash test's numbers are the post's own.
	const post = readFileSync(
		new URL("../../content/blog/bash-only.html", import.meta.url),
		"utf8",
	);
	expect(post).toContain("All 240 runs passed");
	expect(flat).toContain(
		"All 240 runs passed, with the file tools and without.",
	);
	for (const { model, tools, bash } of BASH_TEST) {
		expect(post).toContain(
			`<th scope="row">${model}</th><td>${tools.toLocaleString("en-US")} → ${bash.toLocaleString("en-US")}</td>`,
		);
		expect(flat).toContain(`−${Math.round((1 - bash / tools) * 100)}%`);
	}
	expect(html).toContain('href="/blog/bash-only"');
	// A tie within noise is said as a tie.
	expect(flat).toContain(
		"Level with Codex on the same model: 58.5% to 58.2% on Terminal-Bench 4.0.",
	);
	expect(text).not.toContain("Preliminary");
	expect(html).toContain('href="/blog/harness-1-0"');
	expect(html).toContain('href="/auth/sign-in"');
	expect(html).toContain('href="/auth/sign-up"');
	expect(html).toContain('href="/terms"');
	expect(html).toContain('href="/privacy"');
	expect(html).toContain('href="mailto:support@ytimesy.com"');
	expect(html).toContain('href="https://github.com/y-times-y/ytimesy"');
	expect(text).toContain("Open source");
	const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
	expect(header).toContain('href="https://github.com/y-times-y/ytimesy"');
	expect(header).toContain('aria-label="ytimesy on GitHub (open source)"');
	expect(header).toContain("GitHub");
	expect(header).toContain(`href="${DISCORD_URL}"`);
	expect(header).toContain('aria-label="Join the ytimesy Discord"');
	expect(html).toContain("Discord");
	// No emoji anywhere on the page.
	expect(/\p{Extended_Pictographic}/u.test(text)).toBe(false);
});

it("shows the app as the product's own components render it today", () => {
	const html = renderToStaticMarkup(<LandingPage />);
	const preview = html.slice(html.indexOf('class="landing-preview"'));
	// Inert and described: a picture of the app, not controls.
	expect(preview.slice(0, 500)).toContain('role="img"');
	expect(preview.slice(0, 500)).toContain("inert");
	for (const real of [
		"workspace-shell",
		"project-sidebar",
		"Super agent",
		"Needs you",
		"Recently finished",
		"ytimesy-3",
		"Pull requests",
		"Issues",
	])
		expect(preview, real).toContain(real);
	// The hand-drawn mock is gone.
	expect(html).not.toContain("app-shot");
	expect(html).not.toContain("as-sidebar");
});

it("ends the hero with the marker the first paint waits for, after the preview", () => {
	const html = renderToStaticMarkup(<LandingPage />);
	const end = html.indexOf(`id="${LANDING_HERO_END}"`);
	expect(end).toBeGreaterThan(html.indexOf('class="landing-preview"'));
	expect(end).toBeLessThan(html.indexOf('class="reasons"'));
	expect(html.split(`id="${LANDING_HERO_END}"`)).toHaveLength(2);
});

it("draws the preview in the app's open desktop layout whatever the visitor's window or saved sidebar choice", async () => {
	const css = readFileSync(
		new URL("./landing-page.css", import.meta.url),
		"utf8",
	);
	// The app hides its sidebar unless <html data-sidebar="open"> (set only
	// when signed in): the front page has none, so the preview opens it itself.
	expect(css).toMatch(
		/\.landing-preview \.workspace-shell \{\s*grid-template-columns: 260px/,
	);
	expect(css).toMatch(
		/\.landing-preview \.workspace-shell \.project-sidebar \{\s*opacity: 1;/,
	);
});

it("the hero has each device's own button, all in the HTML, and the other places below", () => {
	const html = renderToStaticMarkup(<LandingPage />);
	const hero = html.slice(
		html.indexOf("landing-hero"),
		html.indexOf("landing-shot-frame"),
	);
	// landing-page.css shows the one for data-visitor: nothing is decided here, so nothing snaps.
	for (const [place, label] of [
		["mac", "Download for Mac"],
		["android", "Download for Android"],
		["ios", "Get it on iPhone"],
		["web", "Open the web app"],
	]) {
		expect(hero).toMatch(
			new RegExp(
				`<a[^>]*landing-for-${place}"[^>]*>(?:(?!</a>)[\\s\\S])*${label}</a>`,
			),
		);
		expect(hero).toContain(`landing-also-${place}`);
	}
	expect(hero).toContain('href="/download/android"');
	expect(hero).toContain('href="/download/ios"');
	expect(hero).not.toContain("soon");
	expect(hero).toContain("Also available for");
	expect(hero).toContain(`href="${GITHUB_URL}"`);
	expect(hero).toContain("View on GitHub");
});

it("the header leads with Download and still offers the web app", () => {
	const html = renderToStaticMarkup(<LandingPage />);
	const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
	// The one filled button goes to the download page.
	expect(header).toMatch(
		/<a[^>]*href="\/download"[^>]*class="landing-button[^"]*"[^>]*>[\s\S]*?Download<\/a>|<a[^>]*class="landing-button[^"]*"[^>]*href="\/download"[^>]*>[\s\S]*?Download<\/a>/,
	);
	expect(header.match(/class="landing-button/g)).toHaveLength(1);
	// The web app stays one click away, as a plain link.
	expect(header).toMatch(/<a[^>]*href="\/auth\/sign-in"[^>]*>Web app<\/a>/);
	expect(header).not.toContain("Get started");
});

it("a signed-in visitor's header opens the app and keeps a Download link", () => {
	const header = renderToStaticMarkup(<LandingHeader signedIn />);
	expect(header).toContain("Open ytimesy");
	expect(header).toContain('href="/download"');
	expect(header).not.toContain("Web app");
});

it("the page closes on Download, with the web app as the quiet second choice", () => {
	const html = renderToStaticMarkup(<LandingPage />);
	const close = html.slice(
		html.indexOf('class="landing-close"'),
		html.indexOf("<footer"),
	);
	expect(close).toMatch(
		/<a[^>]*href="\/download"[^>]*>[\s\S]*?Download for Mac<\/a>/,
	);
	expect(close).toMatch(
		/<a[^>]*href="\/auth\/sign-up"[^>]*>Or use the web app<\/a>/,
	);
	expect(close).not.toContain("Start building");
});
