import appTokensCss from "#/features/mods/app-tokens.css?url";
import lightSchemeCss from "#/features/mods/light-scheme.css?url";
import { lookFiles } from "#/features/mods/look-files";
import modsCss from "#/features/mods/mods.css?url";
import { PREVIEW } from "../preview/preview.gen";
import worldCss from "./world.css?inline";
import type { World } from "./worlds";

export const HERO_TITLE = "AI Software Engineer in the Cloud";

const attribute = (text: string) =>
	text.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const sheet = (href: string) =>
	`<link rel="stylesheet" href="${attribute(new URL(href, location.origin).href)}">`;

/** What the scene can call: the events a mod gets from the app, sent here by the page. */
const SCENE_EVENTS = `<script>(()=>{const on={};window.ytimesy={on:(name,fn)=>{(on[name]??=[]).push(fn);return Promise.resolve()},threads:{list:async()=>[]}};addEventListener("message",e=>{for(const fn of on[e.data?.world]??[])fn({chatId:"demo"})})})()</script>`;

/** A look's page with its own scripts written into it, for a frame that can reach nothing. */
function sceneDocument(files: Record<string, string>) {
	return (files["scene.html"] ?? "")
		.replace(
			/<script src="([^"]+)"><\/script>/g,
			(_, name: string) =>
				`<script>${(files[name] ?? "").replace(/<\/script/gi, "<\\/script")}</script>`,
		)
		.replace("<head>", () => `<head>${SCENE_EVENTS}`);
}

/**
 * One world as a whole page: the look's live scene, the headline and the app
 * (the same markup and stylesheets as the page's own hero, so both lie
 * exactly on top of each other) under the look's own theme.
 */
export async function worldDocument(world: World): Promise<string> {
	const files = await lookFiles(world.id);
	const manifest = JSON.parse(files["mod.json"] ?? "{}") as {
		slots: { type: string; entry: string; scheme?: string }[];
	};
	const themes = manifest.slots.filter((slot) => slot.type === "theme");
	const light = themes.some((slot) => slot.scheme === "light");
	// The page's own sheets, as the browser has them: files when built, style elements in development.
	const pageCss = [
		...document.head.querySelectorAll('link[rel="stylesheet"], style'),
	]
		.map((node) =>
			node instanceof HTMLLinkElement ? sheet(node.href) : node.outerHTML,
		)
		.join("");
	const theme = themes
		.map((slot) => files[slot.entry] ?? "")
		.join("\n")
		.replace(/<\/style/gi, "<\\/style");
	return `<!doctype html><html lang="en" class="dark" data-customization="on" data-mod-background="${world.id}:scene" data-world="${world.id}"${light ? ' data-app-scheme="light"' : ""}><head><meta charset="utf-8">${pageCss}${sheet(appTokensCss)}${sheet(modsCss)}${light ? sheet(lightSchemeCss) : ""}<style>${theme}</style><style>${worldCss}</style></head><body><div class="mod-background"><iframe class="mod-background-frame" sandbox="allow-scripts" title="" srcdoc="${attribute(sceneDocument(files))}"></iframe></div><div class="landing"><main><section class="landing-hero"><p class="landing-title">${HERO_TITLE}</p><div class="landing-actions"></div><div class="landing-shot-frame"><div class="landing-preview" inert>${PREVIEW["super-agent"]}</div></div></section></main></div></body></html>`;
}
