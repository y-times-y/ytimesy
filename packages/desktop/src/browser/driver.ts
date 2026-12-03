/**
 * Drives one browser page for the agent with the Chrome DevTools Protocol:
 * the accessibility tree for what is on the page and its controls (refs are
 * `e<backendNodeId>`, stable while the element exists), Input for clicks and
 * keys, Page for screenshots. No Chromium, Playwright or npm install ships
 * for this: the page is the app's own Electron `WebContents`, reached through
 * `PageSurface`, which a test replaces with a fake.
 */

import { redactedUrl } from "../../../../src/domain/browser-url-policy.ts";
import { BROWSER_LIMITS } from "../../../../src/domain/local-browser.ts";

export type PageEvent =
	| { readonly kind: "console"; readonly type: string; readonly text: string }
	| {
			readonly kind: "request";
			readonly url: string;
			readonly method: string;
			readonly status: number;
	  };

/** One page, as the driver needs it. */
export interface PageSurface {
	url(): string;
	title(): string;
	isLoading(): boolean;
	/**
	 * Whether the page is on screen (the panel shows it). Real mouse input
	 * reaches only a page that paints frames; an unseen page is clicked in
	 * script instead. Absent means seen.
	 */
	interactive?(): boolean;
	/** Loads a URL (already checked by the policy); resolves when it stops loading or fails. */
	load(url: string): Promise<void>;
	cdp<T = Record<string, unknown>>(
		method: string,
		params?: Record<string, unknown>,
	): Promise<T>;
	/** Console and network events, while observing. */
	observe(listener: (event: PageEvent) => void): () => void;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Pauses after an action (a test sets them to 0). */
export const timing = { settleMs: 150, scrollMs: 250 };

const INTERACTIVE = new Set([
	"button",
	"link",
	"textbox",
	"searchbox",
	"combobox",
	"checkbox",
	"radio",
	"switch",
	"tab",
	"menuitem",
	"menuitemcheckbox",
	"menuitemradio",
	"option",
	"slider",
	"spinbutton",
	"listbox",
	"treeitem",
]);

type AxNode = {
	nodeId: string;
	ignored?: boolean;
	role?: { value?: string };
	name?: { value?: string };
	properties?: { name: string; value?: { value?: unknown } }[];
	backendDOMNodeId?: number;
};

export type SnapshotElement = {
	ref: string;
	role: string;
	name: string;
	state?: string;
};

function refOf(backendId: number) {
	return `e${backendId}`;
}

export function backendIdOf(ref: string): number {
	const match = /^e(\d{1,10})$/.exec(ref);
	if (!match) throw new Error("That ref is not valid. Take a new snapshot.");
	return Number(match[1]);
}

/** The page text and its controls. Input values are never read. */
export async function snapshot(page: PageSurface) {
	const [text, tree] = await Promise.all([
		page
			.cdp<{ result?: { value?: string } }>("Runtime.evaluate", {
				expression: "document.body ? document.body.innerText : ''",
				returnByValue: true,
			})
			.then((answer) => answer.result?.value ?? ""),
		page.cdp<{ nodes: AxNode[] }>("Accessibility.getFullAXTree"),
	]);
	const elements: SnapshotElement[] = [];
	let omitted = 0;
	for (const node of tree.nodes ?? []) {
		const role = node.role?.value ?? "";
		if (node.ignored || !INTERACTIVE.has(role) || !node.backendDOMNodeId)
			continue;
		const props = new Map(
			(node.properties ?? []).map((prop) => [prop.name, prop.value?.value]),
		);
		if (props.get("hidden") === true) continue;
		if (elements.length >= BROWSER_LIMITS.snapshotElements) {
			omitted++;
			continue;
		}
		const states = [
			props.get("disabled") === true ? "disabled" : "",
			props.get("checked") === true || props.get("checked") === "true"
				? "checked"
				: "",
			props.get("expanded") === true ? "expanded" : "",
			props.get("required") === true ? "required" : "",
		].filter(Boolean);
		elements.push({
			ref: refOf(node.backendDOMNodeId),
			role,
			name: (node.name?.value ?? "").replace(/\s+/g, " ").trim().slice(0, 120),
			...(states.length ? { state: states.join(" ") } : {}),
		});
	}
	const truncated = text.length > BROWSER_LIMITS.snapshotChars;
	return {
		url: redactedUrl(page.url()),
		title: page.title().slice(0, 300),
		text: text.slice(0, BROWSER_LIMITS.snapshotChars),
		textTruncated: truncated,
		elements,
		...(omitted ? { moreElements: omitted } : {}),
	};
}

/** Waits for the page to stop loading, bounded. */
export async function settle(page: PageSurface, ms = 8000) {
	const end = Date.now() + ms;
	await sleep(timing.settleMs);
	while (page.isLoading() && Date.now() < end) await sleep(100);
}

async function centerOf(page: PageSurface, backendNodeId: number) {
	await page
		.cdp("DOM.scrollIntoViewIfNeeded", { backendNodeId })
		.catch(() => undefined);
	let box: { model?: { content: number[] } };
	try {
		box = await page.cdp("DOM.getBoxModel", { backendNodeId });
	} catch {
		throw new Error(
			"That element is gone or not visible. Take a new snapshot and pick its ref again.",
		);
	}
	const quad = box.model?.content;
	if (!quad || quad.length < 8)
		throw new Error(
			"That element has no visible box. Scroll to it or try another.",
		);
	const xs = [quad[0], quad[2], quad[4], quad[6]] as number[];
	const ys = [quad[1], quad[3], quad[5], quad[7]] as number[];
	const x = xs.reduce((a, b) => a + b, 0) / 4;
	const y = ys.reduce((a, b) => a + b, 0) / 4;
	if (!(x >= 0 && y >= 0))
		throw new Error("That element is outside the visible page.");
	return { x, y };
}

async function mouseClick(page: PageSurface, x: number, y: number) {
	const base = { x, y, button: "left", clickCount: 1 };
	await page.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
	await page.cdp("Input.dispatchMouseEvent", { ...base, type: "mousePressed" });
	await page.cdp("Input.dispatchMouseEvent", {
		...base,
		type: "mouseReleased",
	});
}

/** A click made in script: for a page no one is looking at (it paints no frames to hit-test). */
async function scriptClick(page: PageSurface, backendNodeId: number) {
	let object: { object?: { objectId?: string } };
	try {
		object = await page.cdp("DOM.resolveNode", { backendNodeId });
	} catch {
		throw new Error(
			"That element is gone or not visible. Take a new snapshot and pick its ref again.",
		);
	}
	const objectId = object.object?.objectId;
	if (!objectId) throw new Error("That element is gone. Take a new snapshot.");
	await page.cdp("Runtime.callFunctionOn", {
		objectId,
		functionDeclaration:
			"function () { this.scrollIntoView({ block: 'center', inline: 'center' }); this.click(); }",
	});
}

export async function click(page: PageSurface, ref: string) {
	const backendNodeId = backendIdOf(ref);
	if (page.interactive?.() === false) await scriptClick(page, backendNodeId);
	else {
		const { x, y } = await centerOf(page, backendNodeId);
		await mouseClick(page, x, y);
	}
	await settle(page);
	return { url: redactedUrl(page.url()), title: page.title().slice(0, 300) };
}

type KeyInfo = { key: string; code: string; vk: number; text?: string };
const NAMED_KEYS: Record<string, KeyInfo> = {
	enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
	tab: { key: "Tab", code: "Tab", vk: 9 },
	escape: { key: "Escape", code: "Escape", vk: 27 },
	esc: { key: "Escape", code: "Escape", vk: 27 },
	backspace: { key: "Backspace", code: "Backspace", vk: 8 },
	delete: { key: "Delete", code: "Delete", vk: 46 },
	space: { key: " ", code: "Space", vk: 32, text: " " },
	arrowup: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
	arrowdown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
	arrowleft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
	arrowright: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
	home: { key: "Home", code: "Home", vk: 36 },
	end: { key: "End", code: "End", vk: 35 },
	pageup: { key: "PageUp", code: "PageUp", vk: 33 },
	pagedown: { key: "PageDown", code: "PageDown", vk: 34 },
};
const MODIFIERS: Record<string, number> = {
	alt: 1,
	control: 2,
	ctrl: 2,
	meta: 4,
	command: 4,
	cmd: 4,
	shift: 8,
};

/** "Enter", "a", "Control+a", "Shift+Tab". Throws for anything else. */
export function parseKey(spec: string): { info: KeyInfo; modifiers: number } {
	const parts = spec.split("+").map((part) => part.trim());
	const last = parts.pop() ?? "";
	let modifiers = 0;
	for (const part of parts) {
		const bit = MODIFIERS[part.toLowerCase()];
		if (!bit) throw new Error(`Unknown modifier "${part}".`);
		modifiers |= bit;
	}
	const named = NAMED_KEYS[last.toLowerCase()];
	if (named) return { info: named, modifiers };
	if (/^[a-z0-9]$/i.test(last)) {
		const upper = last.toUpperCase();
		return {
			info: {
				key: last,
				code: /\d/.test(last) ? `Digit${last}` : `Key${upper}`,
				vk: upper.charCodeAt(0),
				text: last,
			},
			modifiers,
		};
	}
	throw new Error(
		`Unknown key "${spec}". Use Enter, Tab, Escape, Backspace, an arrow, a letter or digit, or a chord such as Control+a.`,
	);
}

async function pressKey(page: PageSurface, spec: string) {
	const { info, modifiers } = parseKey(spec);
	const withText = info.text && !(modifiers & ~8);
	const base = {
		key: info.key,
		code: info.code,
		windowsVirtualKeyCode: info.vk,
		nativeVirtualKeyCode: info.vk,
		modifiers,
	};
	await page.cdp("Input.dispatchKeyEvent", {
		...base,
		type: withText ? "keyDown" : "rawKeyDown",
		...(withText ? { text: info.text } : {}),
	});
	await page.cdp("Input.dispatchKeyEvent", { ...base, type: "keyUp" });
}

export async function key(page: PageSurface, spec: string) {
	await pressKey(page, spec);
	await settle(page);
	return { url: redactedUrl(page.url()), title: page.title().slice(0, 300) };
}

export async function type(
	page: PageSurface,
	ref: string,
	text: string,
	submit: boolean,
) {
	const backendNodeId = backendIdOf(ref);
	await page
		.cdp("DOM.scrollIntoViewIfNeeded", { backendNodeId })
		.catch(() => undefined);
	try {
		await page.cdp("DOM.focus", { backendNodeId });
	} catch {
		throw new Error("That element cannot take input. Take a new snapshot.");
	}
	// Replace what the field holds: select all, then insert.
	await page.cdp("Input.dispatchKeyEvent", {
		type: "rawKeyDown",
		key: "a",
		code: "KeyA",
		windowsVirtualKeyCode: 65,
		modifiers: process.platform === "darwin" ? 4 : 2,
		commands: ["selectAll"],
	});
	await page.cdp("Input.dispatchKeyEvent", {
		type: "keyUp",
		key: "a",
		code: "KeyA",
		windowsVirtualKeyCode: 65,
	});
	if (text) await page.cdp("Input.insertText", { text });
	else await pressKey(page, "Delete");
	if (submit) await pressKey(page, "Enter");
	await settle(page, submit ? 8000 : 1000);
	return {
		url: redactedUrl(page.url()),
		title: page.title().slice(0, 300),
		typed: text.length,
	};
}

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

export async function move(
	page: PageSurface,
	input: {
		do: "scroll" | "wait" | "back" | "forward" | "reload";
		direction?: "up" | "down";
		text?: string;
		milliseconds?: number;
	},
) {
	const summary = () => ({
		url: redactedUrl(page.url()),
		title: page.title().slice(0, 300),
	});
	if (input.do === "scroll") {
		const metrics = await page.cdp<{
			cssVisualViewport?: { clientWidth: number; clientHeight: number };
		}>("Page.getLayoutMetrics");
		const width = metrics.cssVisualViewport?.clientWidth ?? 800;
		const height = metrics.cssVisualViewport?.clientHeight ?? 600;
		await page.cdp("Input.dispatchMouseEvent", {
			type: "mouseWheel",
			x: width / 2,
			y: height / 2,
			deltaX: 0,
			deltaY: Math.round(height * 0.8) * (input.direction === "up" ? -1 : 1),
		});
		await sleep(timing.scrollMs);
		return summary();
	}
	if (input.do === "wait") {
		const limit = Math.min(input.milliseconds ?? 1000, 10_000);
		if (!input.text) {
			await sleep(limit);
			return { ...summary(), waited: limit };
		}
		const end = Date.now() + limit;
		while (Date.now() < end) {
			if ((await pageText(page)).includes(input.text))
				return { ...summary(), found: true };
			await sleep(200);
		}
		return { ...summary(), found: false };
	}
	if (input.do === "reload") {
		await page.cdp("Page.reload");
		await settle(page);
		return summary();
	}
	const history = await page.cdp<{
		currentIndex: number;
		entries: { id: number }[];
	}>("Page.getNavigationHistory");
	const target =
		history.entries[history.currentIndex + (input.do === "back" ? -1 : 1)];
	if (!target) throw new Error(`There is no page to go ${input.do} to.`);
	await page.cdp("Page.navigateToHistoryEntry", { entryId: target.id });
	await settle(page);
	return summary();
}

/** A PNG of the visible page, at most `screenshotSide` on its longer side and `screenshotBytes` encoded. */
export async function screenshot(page: PageSurface) {
	const metrics = await page.cdp<{
		cssVisualViewport?: { clientWidth: number; clientHeight: number };
	}>("Page.getLayoutMetrics");
	const width = Math.max(1, metrics.cssVisualViewport?.clientWidth ?? 1024);
	const height = Math.max(1, metrics.cssVisualViewport?.clientHeight ?? 768);
	let scale = Math.min(
		1,
		BROWSER_LIMITS.screenshotSide / Math.max(width, height),
	);
	for (let attempt = 0; attempt < 4; attempt++) {
		const shot = await page.cdp<{ data: string }>("Page.captureScreenshot", {
			format: "png",
			clip: { x: 0, y: 0, width, height, scale },
		});
		// Base64 is 4/3 of the bytes.
		if ((shot.data.length * 3) / 4 <= BROWSER_LIMITS.screenshotBytes)
			return {
				base64: shot.data,
				width: Math.round(width * scale),
				height: Math.round(height * scale),
			};
		scale *= 0.6;
	}
	throw new Error("The page is too large to capture as a screenshot.");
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
		await page.cdp("Network.disable").catch(() => undefined);
		await page.cdp("Runtime.disable").catch(() => undefined);
	}
}
