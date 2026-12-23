import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Desktop } from "./harness";
import type { WebPage } from "./web";

/** A page a journey can read and click: the app's window or a browser. */
export type AnyPage = {
	readonly name: "app" | "browser";
	readonly eval: <T>(code: string) => Promise<T>;
};

export const inApp = (app: Desktop): AnyPage => ({
	name: "app",
	eval: <T>(code: string) => app.c.eval<T>(code, false),
});
export const inBrowser = (web: WebPage): AnyPage => ({
	name: "browser",
	eval: <T>(code: string) => web.page.evaluate(code) as Promise<T>,
});

/** What a person must never read: a validation or database error as the code wrote it. */
export const RAW_ERROR =
	/invalid_format|Invalid UUID|invalid input syntax|"path":|"code":|ZodError|\[object \w+\]/;

/** A request of the page that carried the id of a project that is only on the computer. */
export type LocalIdRequest = { readonly url: string; status: number | null };

const LOCAL_ID = /local-[0-9a-f]{16}/;

/** A server function's address (the build's own naming: its file and name, hashed). */
const serverFnPath = (file: string, name: string) =>
	`/_serverFn/${createHash("sha256").update(`${file}--${name}_createServerFn_handler`).digest("hex")}`;

/** A chat is read by its own id; the project only goes along (a browser asks the server where the chat lives). */
const CHAT_READS = ["getCodexSession", "getCodexSessionDelta"].map((name) =>
	serverFnPath("src/features/sessions/codex-session.fn.ts", name),
);
const carries = (url: string, body: string | null | undefined) => {
	let address = url;
	try {
		address = decodeURIComponent(url);
	} catch {
		// the address as it is
	}
	if (CHAT_READS.some((path) => address.includes(path))) return false;
	return LOCAL_ID.test(`${address} ${body ?? ""}`);
};

/** Every request of the app's window to the server that names a computer-only project, from now on. */
export async function watchLocalIdsInApp(app: Desktop) {
	const seen = new Map<string, LocalIdRequest>();
	app.c.on(
		"Network.requestWillBeSent",
		(sent: {
			requestId: string;
			request: { url: string; postData?: string };
		}) => {
			if (
				/^https?:/.test(sent.request.url) &&
				carries(sent.request.url, sent.request.postData)
			)
				seen.set(sent.requestId, { url: sent.request.url, status: null });
		},
	);
	app.c.on(
		"Network.responseReceived",
		(got: { requestId: string; response: { status: number } }) => {
			const request = seen.get(got.requestId);
			if (request) request.status = got.response.status;
		},
	);
	// A socket is a request too, and Chromium reports it apart.
	app.c.on(
		"Network.webSocketCreated",
		(made: { requestId: string; url: string }) => {
			if (carries(made.url, null))
				seen.set(made.requestId, { url: made.url, status: null });
		},
	);
	await app.c.send("Network.enable");
	return () => [...seen.values()];
}

/** The same for a browser. */
export function watchLocalIdsInBrowser(web: WebPage) {
	const seen: LocalIdRequest[] = [];
	web.page.on("request", (request) => {
		if (!carries(request.url(), request.postData())) return;
		const entry: LocalIdRequest = { url: request.url(), status: null };
		seen.push(entry);
		void request
			.response()
			.then((response) => {
				entry.status = response?.status() ?? null;
			})
			.catch(() => undefined);
	});
	web.page.on("websocket", (socket) => {
		if (carries(socket.url(), null))
			seen.push({ url: socket.url(), status: null });
	});
	return () => [...seen];
}

export async function until<T>(
	what: string,
	read: () => Promise<T>,
	ms = 20_000,
): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const value = await read().catch(() => undefined as T);
		if (value) return value;
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(200);
	}
}

const SETTINGS_TABS = `[...document.querySelectorAll('.settings-nav button')]`;

/** Settings as a person opens it: the account button at the sidebar's foot. */
export async function openSettings(page: AnyPage) {
	await until("the Settings panel", async () => {
		if (await page.eval<boolean>(`${SETTINGS_TABS}.length > 0`)) return true;
		await page.eval(
			"document.querySelector('[data-slot=sidebar] button.sidebar-account')?.click()",
		);
		return false;
	});
}

export const settingsSections = (page: AnyPage) =>
	page.eval<string[]>(`${SETTINGS_TABS}.map((b) => b.textContent.trim())`);

export async function openSettingsSection(page: AnyPage, label: string) {
	await page.eval(
		`${SETTINGS_TABS}.find((b) => b.textContent.trim() === ${JSON.stringify(label)})?.click()`,
	);
	await until(`Settings > ${label}`, () =>
		page.eval<boolean>(
			`${SETTINGS_TABS}.some((b) => b.textContent.trim() === ${JSON.stringify(label)} && b.getAttribute('aria-current') === 'page')`,
		),
	);
}

export const settingsText = (page: AnyPage) =>
	page.eval<string>(
		"document.querySelector('.settings-body')?.innerText ?? ''",
	);

export const closeSettings = (page: AnyPage) =>
	page.eval("document.querySelector('.settings-close')?.click()");

/** Asks a server function about a project as an old page would: what comes back is the refusal a person's page gets. */
export async function askServerFn(
	page: AnyPage,
	fn: { readonly file: string; readonly name: string },
	projectId: string,
) {
	const payload = JSON.stringify({
		t: {
			t: 10,
			i: 0,
			p: {
				k: ["data"],
				v: [
					{
						t: 10,
						i: 1,
						p: { k: ["projectId"], v: [{ t: 1, s: projectId }] },
						o: 0,
					},
				],
			},
			o: 0,
		},
		f: 127,
		m: [],
	});
	const address = `${serverFnPath(fn.file, fn.name)}?payload=${encodeURIComponent(payload)}`;
	return page.eval<{ status: number; text: string }>(
		`fetch(${JSON.stringify(address)}, { headers: { "x-tsr-serverFn": "true", accept: "application/json" } }).then(async (r) => ({ status: r.status, text: await r.text() }))`,
	);
}
