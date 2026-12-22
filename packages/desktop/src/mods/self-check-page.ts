import type { BrowserWindow } from "electron";
import type { ModsSnapshot } from "../../../../src/domain/mods-bridge.ts";
import {
	type InspectInput,
	type InspectReport,
	type LookScreen,
	NARROW_WIDTH,
	SELF_CHECK_GLOBAL,
	type SelfCheckProblem,
	type SelfCheckResult,
} from "../../../../src/domain/mods-self-check.ts";
import { pixelContrast } from "../../../../src/domain/self-check-pixels.ts";
import { isProbeClosing } from "./probe-window.ts";
import type { SelfCheckPage } from "./self-check-guard.ts";

/** Widest picture handed to the agent (the model scales larger ones down anyway). */
const PICTURE_WIDTH = 1000;
const CALL_TIMEOUT_MS = 20_000;

/**
 * The app's page as the self-check sees it: the checks run in the page
 * (features/mods/self-check-host.ts sets `window.__ytimesySelfCheck`) and the
 * pictures are the window's own (capturePage). The window is the hidden probe
 * window (probe-window.ts), never the person's: the narrow width is that
 * window made 560 px wide for a moment, and the toggles a look clicks (right
 * panel, sidebar, Settings) are the probe page's own. The person's window
 * never moves, resizes or changes state because of a check.
 */
export function electronSelfCheckPage(
	window: BrowserWindow,
	/** Sends the folder's current state to the page now; returns its stamp. */
	push: () => number,
): SelfCheckPage {
	const contents = window.webContents;
	/** Asked before every call on the window or its page, also after each wait: the turn can end meanwhile. */
	const gone = () => isProbeClosing(window) || contents.isDestroyed();
	const stillOpen = () => {
		if (gone()) throw new Error("The app's window is closed.");
	};
	const call = async <T>(expression: string): Promise<T> => {
		stillOpen();
		let timer: NodeJS.Timeout | undefined;
		try {
			return await Promise.race([
				contents.executeJavaScript(expression, true) as Promise<T>,
				new Promise<never>((_, reject) => {
					timer = setTimeout(
						() => reject(new Error("The page did not answer the self-check.")),
						CALL_TIMEOUT_MS,
					);
				}),
			]);
		} finally {
			clearTimeout(timer);
		}
	};
	const api = `window[${JSON.stringify(SELF_CHECK_GLOBAL)}]`;
	const ready = async () => {
		if (!(await call<boolean>(`Boolean(${api})`).catch(() => false)))
			throw new Error("The page cannot run the self-check yet.");
	};
	/** The page is laid out at its own width again (pictures after a narrow check show the real window). */
	const settled = (width: number) =>
		call(
			`new Promise((done) => { const end = Date.now() + 3000; const wait = () => innerWidth >= ${width} || Date.now() > end ? setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 350) : setTimeout(wait, 30); wait(); })`,
		).catch(() => undefined);
	/** The probe window at the narrow width (it is never on screen). */
	const narrow = async <T>(work: () => Promise<T>): Promise<T | null> => {
		const [width = 0, height = 0] = window.getContentSize();
		if (width <= NARROW_WIDTH) return null;
		window.setContentSize(NARROW_WIDTH, height);
		try {
			await call(
				`new Promise((done) => { const end = Date.now() + 3000; const wait = () => innerWidth <= ${NARROW_WIDTH} || Date.now() > end ? requestAnimationFrame(() => requestAnimationFrame(done)) : setTimeout(wait, 30); wait(); })`,
			);
			return await work();
		} finally {
			if (!gone()) {
				window.setContentSize(width, height);
				await settled(width);
			}
		}
	};
	/** A hidden window paints on demand: ask for a fresh frame of what the page shows now, and let it land. */
	const painted = async () => {
		stillOpen();
		contents.invalidate();
		await call(
			"new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 300))))",
		).catch(() => undefined);
		stillOpen();
	};
	const capture = async () => {
		await painted();
		const image = await contents.capturePage(undefined, {
			stayHidden: true,
			stayAwake: true,
		});
		if (image.isEmpty()) return null;
		const { width } = image.getSize();
		const fitted =
			width > PICTURE_WIDTH ? image.resize({ width: PICTURE_WIDTH }) : image;
		return fitted.toJPEG(72).toString("base64");
	};
	return {
		begin: async () => {
			await ready();
			await call(`${api}.begin()`);
		},
		check: async (before: ModsSnapshot, options?: { narrow?: boolean }) => {
			await ready();
			const stamp = push();
			const input = JSON.stringify({ before, stamp });
			const wide = await call<SelfCheckResult>(`${api}.check(${input})`);
			// The narrow width is asked for once, as the turn ends.
			const atNarrow = options?.narrow
				? await narrow(() =>
						call<SelfCheckResult>(`${api}.check(${input}, true)`),
					)
				: null;
			// Text over a picture or scene is judged on the window's own pixels.
			const onPixels: SelfCheckProblem[] = [];
			if (wide.pixels?.items.length && !gone()) {
				try {
					await painted();
					const image = await contents.capturePage(undefined, {
						stayHidden: true,
						stayAwake: true,
					});
					const { width, height } = image.getSize();
					if (!image.isEmpty())
						for (const finding of pixelContrast(
							{ data: image.toBitmap(), width, height },
							wide.pixels,
						))
							onPixels.push({
								kind: "contrast",
								key: finding.key,
								detail: finding.detail,
							});
				} catch {
					// No picture: the text over a picture is simply not judged.
				}
			}
			const problems: SelfCheckProblem[] = [
				...wide.problems,
				...onPixels,
				...(atNarrow?.problems ?? []).filter(
					(problem) => !wide.problems.some((seen) => seen.key === problem.key),
				),
			];
			return { ok: problems.length === 0, problems, looked: wide.looked };
		},
		capture: () => capture().catch(() => null),
		show: async (screen: LookScreen) => {
			await ready();
			if (screen === "narrow") {
				const [width = 0, height = 0] = window.getContentSize();
				if (width > NARROW_WIDTH) window.setContentSize(NARROW_WIDTH, height);
				await call(
					"new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 300))",
				);
				return async () => {
					if (gone()) return;
					window.setContentSize(width, height);
					await settled(width);
				};
			}
			await call(`${api}.show(${JSON.stringify(screen)})`);
			return async () => {
				await call(`${api}.restore()`).catch(() => undefined);
			};
		},
		inspect: async (input: InspectInput, screen?: LookScreen) => {
			await ready();
			if (screen && screen !== "narrow")
				await call(`${api}.show(${JSON.stringify(screen)})`);
			try {
				return await call<InspectReport>(
					`${api}.inspect(${JSON.stringify(input)})`,
				);
			} finally {
				if (screen && screen !== "narrow")
					await call(`${api}.restore()`).catch(() => undefined);
			}
		},
		preview: async (before: ModsSnapshot | null) => {
			await ready();
			await call(`${api}.preview(${JSON.stringify(before)})`);
		},
	};
}
