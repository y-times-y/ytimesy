/**
 * The cloud tool's browser_inspect, on the open page: rendered text, controls
 * (without input values), assertions and a bounded console and network
 * observation. It only reads; every page-changing action goes through the
 * helper (tools.ts).
 */

import { redactedUrl } from "../../../../src/domain/browser-url-policy.ts";
import type { PageSurface } from "./page.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function pageText(page: PageSurface) {
	const answer = await page.cdp<{ result?: { value?: string } }>(
		"Runtime.evaluate",
		{
			expression: "document.body ? document.body.innerText : ''",
			returnByValue: true,
		},
	);
	return answer.result?.value ?? "";
}

const APP_ERROR_EXPRESSION = `(() => {
  const overlay = document.querySelector('vite-error-overlay, #webpack-dev-server-client-overlay, nextjs-portal [data-nextjs-dialog]');
  if (overlay) return 'a dev-server error overlay';
  const lead = /^(something went wrong|application error|unhandled (runtime )?error|internal server error|an (unexpected )?error (has )?occurred|missing or invalid server configuration)/i;
  for (const node of document.querySelectorAll('h1, h2, h3, [role="alert"], strong')) {
    const text = (node.innerText || '').trim().replace(/\\s+/g, ' ');
    if (text.length <= 120 && lead.test(text) && node.getClientRects().length) return text;
  }
  return '';
})()`;

function sameUrl(a: string, b: string) {
	const clean = (value: string) => {
		try {
			const url = new URL(value);
			url.hash = "";
			return url.href.endsWith("/") ? url.href.slice(0, -1) : url.href;
		} catch {
			return value;
		}
	};
	return clean(a) === clean(b);
}

/** The cloud tool's browser_inspect, on this page: same result shape. */
export async function inspect(
	page: PageSurface,
	input: {
		url: string;
		assertions: readonly {
			selector: string;
			expectedText?: string;
			visible: boolean;
		}[];
		observeMilliseconds: number;
	},
) {
	if (!sameUrl(page.url(), input.url))
		throw new Error(
			`The requested page is not open in the browser. Open page: ${redactedUrl(page.url()) || "none"}.`,
		);
	const consoleEntries: { type: string; text: string }[] = [];
	const network: { url: string; method: string; status: number }[] = [];
	// The helper keeps Runtime and Network enabled on this page; enabling again is harmless.
	await page.cdp("Runtime.enable").catch(() => undefined);
	await page.cdp("Network.enable").catch(() => undefined);
	const stop = page.observe((event) => {
		if (event.kind === "console" && consoleEntries.length < 30)
			consoleEntries.push({
				type: event.type,
				text: event.text.slice(0, 1000),
			});
		if (event.kind === "request" && network.length < 50)
			network.push({
				url: redactedUrl(event.url) || event.url.slice(0, 200),
				method: event.method,
				status: event.status,
			});
	});
	try {
		const assertions: { selector: string; passed: boolean; reason: string }[] =
			[];
		for (const assertion of input.assertions) {
			const expression = `(() => {
				const nodes = document.querySelectorAll(${JSON.stringify(assertion.selector)});
				if (nodes.length !== 1) return { count: nodes.length };
				const node = nodes[0];
				const visible = !!(node.getClientRects().length) && getComputedStyle(node).visibility !== 'hidden';
				return { count: 1, visible, text: (node.innerText || '').slice(0, 20000) };
			})()`;
			const answer = await page
				.cdp<{
					result?: {
						value?: { count: number; visible?: boolean; text?: string };
					};
				}>("Runtime.evaluate", { expression, returnByValue: true })
				.catch(() => ({ result: undefined }));
			const value = answer.result?.value;
			const passed =
				value?.count === 1 &&
				value.visible === assertion.visible &&
				(assertion.expectedText === undefined ||
					(value.text ?? "").includes(assertion.expectedText));
			assertions.push({
				selector: assertion.selector,
				passed,
				reason: passed
					? "Matched"
					: value?.count !== 1
						? "Selector must match exactly one element"
						: value.visible !== assertion.visible
							? "Visibility differed"
							: "Expected text was not found",
			});
		}
		await sleep(input.observeMilliseconds);
		const evaluated = async <T>(expression: string, fallback: T) =>
			(
				await page
					.cdp<{ result?: { value?: T } }>("Runtime.evaluate", {
						expression,
						returnByValue: true,
					})
					.catch(() => ({ result: undefined }))
			).result?.value ?? fallback;
		const appError = await evaluated<string>(APP_ERROR_EXPRESSION, "");
		const text = await pageText(page);
		const controls = await evaluated<
			{ tag: string; role: string; type: string; label: string }[]
		>(
			`Array.from(document.querySelectorAll('button,a,input,textarea,select,[role="button"]')).slice(0, 100).map(node => ({ tag: node.tagName.toLowerCase(), role: node.getAttribute('role') || '', type: node.getAttribute('type') || '', label: (node.getAttribute('aria-label') || (node.matches('button,a,[role="button"]') ? node.textContent : '') || '').slice(0, 200) }))`,
			[],
		);
		return {
			passed: !appError && assertions.every((assertion) => assertion.passed),
			appError,
			url: redactedUrl(page.url()),
			title: page.title().slice(0, 1000),
			snapshot: text.slice(0, 24000),
			truncated: text.length > 24000,
			controls,
			assertions,
			console: consoleEntries,
			network,
			observationMilliseconds: input.observeMilliseconds,
		};
	} finally {
		stop();
	}
}
