import type { ModsSnapshot } from "#/domain/mods-bridge";
import {
	type InspectInput,
	type InspectReport,
	type LookScreen,
	SELF_CHECK_GLOBAL,
	type SelfCheckResult,
} from "#/domain/mods-self-check";
import { probeMode } from "#/features/app/probe-mode";
import { customizationsCss } from "./customizations-host";
import { customizationsStore } from "./customizations-store";
import { inspectPage } from "./inspect-page";
import {
	checkChange,
	inspectPage as inspectChecks,
	inspectNarrow,
} from "./self-check";
import { paintUserStyles } from "./user-styles";

/**
 * The desktop app's page side of the Customize chat's self-check: what the
 * main process calls (packages/desktop/src/mods/self-check-page.ts) to check
 * the page against the last good version, picture standard screens, and
 * preview the page without the pending change. Nothing here writes a file.
 */

const MAX_ERRORS = 20;
/** What the hidden probe window's preload answers to a call it will not make. */
const PROBE_REFUSAL = "The preview window does not do this";
let errors: string[] = [];
let shownStamp = 0;
/** The page has shown the folder at least once (the hidden probe waits for this). */
let shownAny = false;
let restoreScreen: (() => Promise<void>) | null = null;

/** The desktop snapshot the page shows now carries this stamp. */
export function noteShownStamp(stamp: number | undefined) {
	shownAny = true;
	if (typeof stamp === "number" && stamp > shownStamp) shownStamp = stamp;
}

const frames = () =>
	new Promise<void>((done) =>
		requestAnimationFrame(() => requestAnimationFrame(() => done())),
	);
const until = async (ready: () => boolean, ms = 3000) => {
	const end = Date.now() + ms;
	while (!ready() && Date.now() < end)
		await new Promise((done) => setTimeout(done, 30));
	return ready();
};
const click = (selector: string) => {
	const element = document.querySelector<HTMLElement>(selector);
	element?.click();
	return Boolean(element);
};

function cssNow() {
	return customizationsCss(customizationsStore.get());
}
function cssOf(snapshot: ModsSnapshot) {
	return customizationsCss({ source: "desktop", snapshot });
}

async function openSidebar() {
	if (document.documentElement.dataset.sidebar === "open") return null;
	click(".left-sidebar-toggle");
	await until(() => document.documentElement.dataset.sidebar === "open", 1500);
	return async () => {
		if (document.documentElement.dataset.sidebar === "open")
			click(".sidebar-brand-toggle, .left-sidebar-toggle");
	};
}

async function show(screen: LookScreen): Promise<() => Promise<void>> {
	if (screen === "sidebar") return (await openSidebar()) ?? (async () => {});
	if (screen === "right-panel") {
		const toggle = ".workspace-inspector-toggle";
		const open = () =>
			document.querySelector(toggle)?.getAttribute("aria-expanded") === "true";
		if (open()) return async () => {};
		click(toggle);
		await until(open, 1500);
		return async () => {
			if (open()) click(toggle);
		};
	}
	if (screen === "settings") {
		if (document.querySelector("[data-slot=settings]")) return async () => {};
		const closeSidebar = await openSidebar();
		click("[data-slot=sidebar] button.sidebar-account");
		await until(() => Boolean(document.querySelector("[data-slot=settings]")));
		return async () => {
			click("[data-slot=settings] .settings-close");
			await until(() => !document.querySelector("[data-slot=settings]"), 1500);
			await closeSidebar?.();
		};
	}
	return async () => {};
}

export type SelfCheckApi = {
	/** The page shows the mods folder (a hidden probe window is ready to be looked at). */
	ready(): boolean;
	begin(): void;
	check(
		input: { readonly before: ModsSnapshot; readonly stamp: number },
		narrow?: boolean,
	): Promise<SelfCheckResult>;
	preview(before: ModsSnapshot | null): void;
	show(screen: LookScreen): Promise<void>;
	restore(): Promise<void>;
	inspect(input: InspectInput): InspectReport;
};

/** Sets the page's self-check entry and records page errors; returns the undo. */
export function installSelfCheck(): () => void {
	const onError = (event: ErrorEvent) => {
		// A mod frame's errors are the mod's (it goes back by itself), not the page's.
		if (event.filename?.startsWith("about:srcdoc")) return;
		// The hidden probe window loads the page fresh: the server markup's hydration notice (known on main) is the load's, not the change's.
		if (
			probeMode() &&
			/Minified React error #418|Hydration failed/.test(String(event.message))
		)
			return;
		// Chromium's notice when a resize settles over two frames: not a fault (the narrow check resizes).
		if (/ResizeObserver loop/.test(String(event.message))) return;
		errors = [...errors, String(event.message || event.error)].slice(
			-MAX_ERRORS,
		);
	};
	const onRejection = (event: PromiseRejectionEvent) => {
		const reason = event.reason;
		// The hidden probe window refuses what it must not do (probe-window.ts): not a fault of the change.
		if (reason instanceof Error && reason.message.startsWith(PROBE_REFUSAL))
			return;
		errors = [
			...errors,
			`Unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`,
		].slice(-MAX_ERRORS);
	};
	window.addEventListener("error", onError);
	window.addEventListener("unhandledrejection", onRejection);
	const api: SelfCheckApi = {
		ready: () => shownAny,
		begin() {
			errors = [];
		},
		async check(input, narrow = false) {
			// The page shows the folder as it is now (the push just sent), and has painted it.
			await until(() => shownStamp >= input.stamp);
			await frames();
			// Fonts the change brings are loaded before they are measured.
			await Promise.race([
				document.fonts.ready,
				new Promise((done) => setTimeout(done, 3000)),
			]);
			const afterCss = cssNow();
			const result = checkChange(window, {
				apply: paintUserStyles,
				beforeCss: cssOf(input.before),
				afterCss,
				inspect: narrow ? inspectNarrow : inspectChecks,
				pageErrors: narrow ? [] : errors,
			});
			// Each error counts once: a fix is judged by what happens after it.
			if (!narrow) errors = [];
			return result;
		},
		preview(before) {
			paintUserStyles(before ? cssOf(before) : cssNow());
		},
		async show(screen) {
			await restoreScreen?.();
			restoreScreen = await show(screen);
			await frames();
			await new Promise((done) => setTimeout(done, 250));
		},
		inspect(input) {
			return inspectPage(window, input);
		},
		async restore() {
			const restore = restoreScreen;
			restoreScreen = null;
			await restore?.();
			await frames();
		},
	};
	(window as unknown as Record<string, unknown>)[SELF_CHECK_GLOBAL] = api;
	return () => {
		window.removeEventListener("error", onError);
		window.removeEventListener("unhandledrejection", onRejection);
		delete (window as unknown as Record<string, unknown>)[SELF_CHECK_GLOBAL];
	};
}
