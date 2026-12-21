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
import type { SelfCheckPage } from "./self-check-guard.ts";

/** Widest picture handed to the agent (the model scales larger ones down anyway). */
const PICTURE_WIDTH = 1000;
const CALL_TIMEOUT_MS = 20_000;

/**
 * The app's page as the self-check sees it: the checks run in the page
 * (features/mods/self-check-host.ts sets `window.__ytimesySelfCheck`), the
 * pictures are the window's own (capturePage), and the narrow width is an
 * emulated viewport, so the person's window never moves or resizes.
 */
export function electronSelfCheckPage(
	window: BrowserWindow,
	/** Sends the folder's current state to the page now; returns its stamp. */
	push: () => number,
): SelfCheckPage {
	const contents = window.webContents;
	const call = async <T>(expression: string): Promise<T> => {
		if (contents.isDestroyed()) throw new Error("The app's window is closed.");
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
	/** A narrow viewport inside the same window (nothing moves on screen). */
	const narrow = async <T>(work: () => Promise<T>): Promise<T | null> => {
		const [width = 0, height = 0] = window.getContentSize();
		if (width <= NARROW_WIDTH) return null;
		contents.enableDeviceEmulation({
			screenPosition: "desktop",
			screenSize: { width, height },
			viewPosition: { x: 0, y: 0 },
			deviceScaleFactor: 0,
			viewSize: { width: NARROW_WIDTH, height },
			scale: 1,
		});
		try {
			await call(
				`new Promise((done) => { const end = Date.now() + 3000; const wait = () => innerWidth <= ${NARROW_WIDTH} || Date.now() > end ? requestAnimationFrame(() => requestAnimationFrame(done)) : setTimeout(wait, 30); wait(); })`,
			);
			return await work();
		} finally {
			contents.disableDeviceEmulation();
			await settled(width);
		}
	};
	const capture = async () => {
		if (contents.isDestroyed()) return null;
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
			// The narrow width squeezes the window on screen: only when asked.
			const atNarrow = options?.narrow
				? await narrow(() =>
						call<SelfCheckResult>(`${api}.check(${input}, true)`),
					)
				: null;
			// Text over a picture or scene is judged on the window's own pixels.
			const onPixels: SelfCheckProblem[] = [];
			if (wide.pixels?.items.length && !contents.isDestroyed()) {
				try {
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
				if (width > NARROW_WIDTH)
					contents.enableDeviceEmulation({
						screenPosition: "desktop",
						screenSize: { width, height },
						viewPosition: { x: 0, y: 0 },
						deviceScaleFactor: 0,
						viewSize: { width: NARROW_WIDTH, height },
						scale: 1,
					});
				await call(
					"new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 300))",
				);
				return async () => {
					contents.disableDeviceEmulation();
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
