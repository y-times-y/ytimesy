import { z } from "zod";
import { VM_SECRETS_PYTHON } from "#/domain/vm-secret-redaction";
import { shownWindow } from "./turn-secrets";
import { VISIBLE_APP_ERROR_SOURCE } from "./visible-app-error";

export const browserAssertion = z.object({
	selector: z.string().min(1).max(500),
	expectedText: z.string().max(2000).optional(),
	visible: z.boolean().default(true),
});

export const browserInspection = z.object({
	passed: z.boolean(),
	/** What the page shows instead of the app (a crash heading or error overlay), or "". */
	appError: z.string().default(""),
	url: z.string(),
	title: z.string(),
	snapshot: z.string(),
	truncated: z.boolean(),
	controls: z.array(
		z.object({
			tag: z.string(),
			role: z.string(),
			label: z.string(),
			type: z.string(),
		}),
	),
	assertions: z.array(
		z.object({
			selector: z.string(),
			passed: z.boolean(),
			reason: z.string(),
		}),
	),
	console: z.array(z.object({ type: z.string(), text: z.string() })),
	network: z.array(
		z.object({ url: z.string(), method: z.string(), status: z.number() }),
	),
	observationMilliseconds: z.number(),
});

/** The most of each text that is shown. */
const PAGE_TEXT_LIMITS = {
	snapshot: 24_000,
	title: 1_000,
	console: 1_000,
	label: 200,
} as const;

/** Reads [text, limit] pairs and prints the texts, the VM's secrets replaced before each is cut. */
const CUT_TEXTS_SCRIPT = `${VM_SECRETS_PYTHON}
import sys
forms = vm_secret_forms()
print(json.dumps([''.join(masked([text], forms))[:limit] for text, limit in json.load(sys.stdin)]))`;

// Trusted guest program: no arbitrary page evaluation, request headers, cookies or form values.
// The page asked for matches Chrome's own URL ignoring a trailing "/" and a #fragment.
export const BROWSER_INSPECTION_SOURCE = `
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const require = createRequire(process.argv[1] + '/package.json');
const { chromium } = require('playwright-core');
const input = JSON.parse(process.argv[2]);
${VISIBLE_APP_ERROR_SOURCE}
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222', { timeout: 10000 });
try {
  const same = (value) => { try { const url = new URL(value); url.hash = ''; return url.href.endsWith('/') ? url.href.slice(0, -1) : url.href; } catch { return value; } };
  const pages = browser.contexts().flatMap(context => context.pages());
  const page = pages.find(page => page.url() === input.url) ?? pages.find(page => same(page.url()) === same(input.url));
  if (!page) throw new Error('The requested page is not open in the shared browser. Open pages: ' + (pages.map(page => page.url()).filter(url => /^https?:/.test(url)).join(', ') || 'none') + '.');
  const cleanUrl = value => { const url = new URL(value); if (!['http:', 'https:'].includes(url.protocol)) return url.protocol; url.search = ''; url.hash = ''; url.username = ''; url.password = ''; return url.href; };
  const consoleEntries = [];
  const network = [];
  page.on('console', message => {
    if (consoleEntries.length < 30) consoleEntries.push({ type: message.type(), text: message.text() });
  });
  page.on('pageerror', error => {
    if (consoleEntries.length < 30) consoleEntries.push({ type: 'pageerror', text: error.message });
  });
  page.on('response', response => {
    if (network.length < 50) network.push({ url: cleanUrl(response.url()), method: response.request().method(), status: response.status() });
  });
  const assertions = [];
  for (const assertion of input.assertions) {
    const locator = page.locator(assertion.selector);
    const count = await locator.count();
    const visible = count === 1 && await locator.isVisible();
    const actualText = count === 1 ? await locator.innerText({ timeout: 3000 }).catch(() => '') : '';
    const passed = count === 1 && visible === assertion.visible && (assertion.expectedText === undefined || actualText.includes(assertion.expectedText));
    assertions.push({ selector: assertion.selector, passed, reason: passed ? 'Matched' : count !== 1 ? 'Selector must match exactly one element' : visible !== assertion.visible ? 'Visibility differed' : 'Expected text was not found' });
  }
  await page.waitForTimeout(input.observeMilliseconds);
  const appError = await visibleAppError(page);
  const snapshot = await page.locator('body').innerText({ timeout: 5000 });
  const controls = await page.locator('button,a,input,textarea,select,[role="button"]').evaluateAll(nodes => nodes.slice(0, 100).map(node => ({ tag: node.tagName.toLowerCase(), role: node.getAttribute('role') || '', type: node.getAttribute('type') || '', label: (node.getAttribute('aria-label') || (node.matches('button,a,[role="button"]') ? node.textContent : '') || '') })));
  const title = await page.title();
  const limits = ${JSON.stringify(PAGE_TEXT_LIMITS)};
  const logged = consoleEntries.slice();
  const texts = [[snapshot, limits.snapshot], [title, limits.title], ...logged.map(entry => [entry.text, limits.console]), ...controls.map(control => [control.label, limits.label])];
  const [shownSnapshot, shownTitle, ...rest] = JSON.parse(execFileSync('python3', ['-c', ${JSON.stringify(CUT_TEXTS_SCRIPT)}], { input: JSON.stringify(texts), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  const shownConsole = logged.map((entry, index) => ({ ...entry, text: rest[index] }));
  const shownControls = controls.map((control, index) => ({ ...control, label: rest[logged.length + index] }));
  console.log(JSON.stringify({ passed: !appError && assertions.every(assertion => assertion.passed), appError, url: cleanUrl(page.url()), title: shownTitle, snapshot: shownSnapshot, truncated: snapshot.length > limits.snapshot, controls: shownControls, assertions, console: shownConsole, network, observationMilliseconds: input.observeMilliseconds }));
} finally {
  await browser.close();
}
`;

/** Without what a cut may have left of a value only the turn knows (turn-secrets.ts). */
export function shownInspection(page: z.infer<typeof browserInspection>) {
	const shown = (text: string, cut: boolean) =>
		cut ? shownWindow(text, undefined, { goesOn: true }).text : text;
	const limits = PAGE_TEXT_LIMITS;
	return {
		...page,
		title: shown(page.title, page.title.length >= limits.title),
		snapshot: shown(page.snapshot, page.truncated),
		controls: page.controls.map((control) => ({
			...control,
			label: shown(control.label, control.label.length >= limits.label),
		})),
		console: page.console.map((entry) => ({
			...entry,
			text: shown(entry.text, entry.text.length >= limits.console),
		})),
	};
}
