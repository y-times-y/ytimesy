import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { seedCanvasChat } from "../many-chats";
import { waitUntil } from "../mods";

const context = inject("e2e");

const HTML = `<!doctype html><style>body{margin:0;background:#dde}section{width:1200px;height:700px;background:#fff}</style><section data-artboard><h1>Checkout</h1></section>`;

type Stage = {
	readonly fills: boolean;
	readonly corners: boolean;
	readonly expanded: boolean;
	readonly asked: number;
	readonly loads: number;
};

// 2027-01-01, the owner: the canvas's expand button could freeze the app until
// its Dock icon was clicked. It put the window in macOS's own full screen; now
// the canvas fills the window it is in. (The page's call is only recorded here:
// a real one would take over the screen of whoever runs this.)
test("the canvas's expand button fills the app's window, never macOS full screen, and Escape goes back", () =>
	journey(
		context,
		"canvas-expand",
		async (app) => {
			await app.addProjectFromFolder();
			const made = await app.startChat("hello there");
			await app.waitForReply(made.chatId, "hello there");
			let chatId = "";
			await app.whileClosed(() => {
				chatId = seedCanvasChat({
					profile: app.profile,
					projectFolder: app.repos["shop-app"] as string,
					title: "Checkout",
					html: HTML,
				});
			});
			await app.openThread(chatId);
			const has = (selector: string) =>
				app.c.eval<boolean>(
					`Boolean(document.querySelector(${JSON.stringify(selector)}))`,
					false,
				);
			await waitUntil(() => has(".canvas-card-open"), "the canvas card");
			await app.c.eval(
				`document.querySelector(".canvas-card-open").click()`,
				false,
			);
			await waitUntil(
				() => has('.canvas-world[data-revealed="true"]'),
				"the canvas in the panel",
			);
			await app.c.eval(
				`(() => {
					window.__asked = 0;
					window.__loads = 0;
					Element.prototype.requestFullscreen = () => { window.__asked++; return Promise.resolve(); };
					document.querySelector(".canvas-stage iframe").addEventListener("load", () => window.__loads++);
				})()`,
				false,
			);
			const stage = () =>
				app.c.eval<Stage>(
					`(() => {
						const el = document.querySelector(".canvas-stage");
						const r = el.getBoundingClientRect();
						const at = (x, y) => el.contains(document.elementFromPoint(x, y));
						return {
							fills: r.x === 0 && r.y === 0 && r.width === innerWidth && r.height === innerHeight,
							corners: at(4, 4) && at(innerWidth - 4, 4) && at(4, innerHeight - 4) && at(innerWidth - 4, innerHeight - 4),
							expanded: el.dataset.expanded === "true",
							asked: window.__asked,
							loads: window.__loads,
						};
					})()`,
					false,
				);
			const press = (label: string) =>
				app.c.eval(
					`document.querySelector('.canvas-zoom-bar [aria-label="${label}"]').click()`,
					false,
				);
			const pressEscape = async () => {
				for (const type of ["keyDown", "keyUp"])
					await app.c.send("Input.dispatchKeyEvent", {
						type,
						key: "Escape",
						code: "Escape",
						windowsVirtualKeyCode: 27,
					});
			};
			const open = { fills: true, corners: true, expanded: true };
			const small = { fills: false, corners: false, expanded: false };

			await press("Expand to full view");
			expect(
				(await stage()).asked,
				"macOS full screen is never asked for",
			).toBe(0);
			expect(await stage()).toMatchObject(open);
			await press("Exit full view");
			expect(await stage()).toMatchObject(small);

			// Escape from the app's own controls, and with the canvas itself focused.
			await press("Expand to full view");
			await pressEscape();
			await waitUntil(
				async () => !(await stage()).expanded,
				"Escape leaving the full view",
			);
			await press("Expand to full view");
			for (const type of ["mousePressed", "mouseReleased"])
				await app.c.send("Input.dispatchMouseEvent", {
					type,
					x: 400,
					y: 400,
					button: "left",
					clickCount: 1,
				});
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.activeElement?.tagName === "IFRAME"`,
						false,
					),
				"the canvas focused",
			);
			await pressEscape();
			await waitUntil(
				async () => !(await stage()).expanded,
				"Escape inside the canvas leaving the full view",
			);

			// Back and forth quickly: it ends where the last press left it, the document never reloaded.
			for (let n = 0; n < 10; n++) {
				await press("Expand to full view");
				await press("Exit full view");
			}
			expect(await stage()).toMatchObject({ ...small, asked: 0, loads: 0 });
			const { toasts, pageErrors } = await app.problems();
			expect(toasts).toEqual([]);
			expect(pageErrors).toEqual([]);
		},
		{ repos: ["shop-app"] },
	));
