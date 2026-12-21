/**
 * What a person sees on the first launch, read from the page itself: the page
 * is sampled from the first page the app opens (the loading screen) through
 * the settled sign-in card, every ~50 ms and at every change, and each main
 * frame address is kept. The same sampler runs on the web's page, so the
 * check is proven able to see the website's front page.
 */
import type { Page } from "playwright-core";
import type { Cdp } from "../../../scripts/ademark/lib";

/** Stable parts of the website's front page (src/features/landing/landing-page.tsx) and of nothing else. */
export const LANDING_MARKERS = {
	"landing root": ".landing",
	"hero heading": "#landing-title",
	"hero end marker": "#landing-hero-end",
	"landing header": ".landing-header",
	"download link": 'a[href="/download"]',
} as const;
/** The front page's headline, found in the page's text. */
export const LANDING_HEADLINE = "AI Software Engineer in the Cloud";
/** The sign-in card: its email and password fields. */
export const SIGN_IN_CARD = `Boolean(document.querySelector('input[type="email"]') && document.querySelector('input[type="password"]'))`;
/** Addresses a first launch never shows. */
export const MARKETING_PATH = /^\/(download|blog|privacy|terms)(\/|$)/;

export type Sample = {
	t: number;
	url: string;
	hits: string[];
	card: boolean;
	text: string;
};

const BINDING = "__e2eFirstLaunch";

/** Runs in every new document of the page (before its own scripts). */
const SAMPLER = `(() => {
	const markers = ${JSON.stringify(LANDING_MARKERS)};
	let lastKey = "";
	const look = (always) => {
		const root = document.documentElement;
		if (!root) return;
		const hits = Object.keys(markers).filter((name) => document.querySelector(markers[name]));
		const text = document.body ? document.body.innerText : "";
		if (text.includes(${JSON.stringify(LANDING_HEADLINE)})) hits.push("headline text");
		const card = ${SIGN_IN_CARD};
		const key = location.href + "|" + hits.join(",") + "|" + card;
		if (!always && key === lastKey) return;
		lastKey = key;
		window.${BINDING}(JSON.stringify({ t: Math.round(performance.timeOrigin + performance.now()), url: location.href, hits, card, text: text.replace(/\\s+/g, " ").slice(0, 80) }));
	};
	look(true);
	setInterval(() => look(true), 50);
	new MutationObserver(() => look(false)).observe(document, { childList: true, subtree: true });
})()`;

/** The page's samples and the main frame's addresses since `attach`. */
export class FirstLaunchWatch {
	readonly samples: Sample[] = [];
	readonly navigations: string[] = [];

	/** Samples every new document of this page from now on (Chrome DevTools protocol). */
	async attach(c: Cdp) {
		c.on("Runtime.bindingCalled", (p) => {
			if (p.name === BINDING) this.samples.push(JSON.parse(p.payload));
		});
		c.on("Page.frameNavigated", (p) => {
			if (!p.frame.parentId) this.navigations.push(p.frame.url);
		});
		await c.send("Page.enable");
		await c.send("Runtime.addBinding", { name: BINDING });
		await c.send("Page.addScriptToEvaluateOnNewDocument", { source: SAMPLER });
		// The document already open when the watch started is sampled too.
		await c.eval(SAMPLER, false).catch(() => undefined);
	}

	/** The same sampling on a browser tab (Playwright), for the web's page. */
	async attachPage(page: Page) {
		await page.exposeBinding(BINDING, (_source, payload: string) => {
			this.samples.push(JSON.parse(payload));
		});
		page.on("framenavigated", (frame) => {
			if (!frame.parentFrame()) this.navigations.push(frame.url());
		});
		await page.addInitScript({ content: SAMPLER });
	}

	/** What the samples showed: every landing marker ever seen, the addresses, and whether the card showed. */
	summary() {
		const landing = new Set<string>();
		const addresses = new Set<string>();
		for (const sample of this.samples) {
			for (const hit of sample.hits) landing.add(hit);
			addresses.add(sample.url);
		}
		for (const url of this.navigations) addresses.add(url);
		const paths = [...addresses].map((url) => {
			try {
				const parsed = new URL(url);
				return parsed.protocol === "file:"
					? parsed.pathname.split("/").pop()
					: parsed.pathname;
			} catch {
				return url;
			}
		});
		return {
			count: this.samples.length,
			spanMs: this.samples.length
				? (this.samples.at(-1) as Sample).t - (this.samples[0] as Sample).t
				: 0,
			landing: [...landing],
			cardSeen: this.samples.some((sample) => sample.card),
			marketingPaths: paths.filter((path) => MARKETING_PATH.test(path ?? "")),
			paths: [...new Set(paths)],
		};
	}
}
