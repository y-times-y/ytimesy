import { MOD_DATA_CODES } from "./mod-data";
import {
	MOD_API_VERSION,
	MOD_CAPABILITY_LABELS,
	MOD_EVENTS,
	MOD_ICONS,
	MOD_SLOT_TYPES,
} from "./mod-manifest";
import { SHADER_EXAMPLE_FILES, SHADER_EXAMPLE_ID } from "./mod-shader-example";
import { SHADER_HELP } from "./mod-shader-help";
import { SURFACE_GUIDE, SURFACE_SLOT_HELP } from "./mod-surface-guide";
import {
	GROUP_BY_PROJECT_CSS,
	UI_CONTROLS,
	UI_REGIONS,
	UI_TOKENS,
} from "./ui-regions";

/**
 * The guide the Customize chat's agent reads: `AGENTS.md` at the top of the
 * mods folder, and the built-in skill under `.agents/skills/` (picked up like
 * any repository skill). Generated from the pinned lists, so it never names a
 * region or token the app does not have. The app rewrites both files when
 * they change; the person's own files are never touched.
 */

const SKILL_PATH = ".agents/skills/customize-ytimesy/SKILL.md";

function regionTable() {
	return Object.entries(UI_REGIONS)
		.map(([name, what]) => `| \`[data-slot="${name}"]\` | ${what} |`)
		.join("\n");
}

function controlTable() {
	return Object.entries(UI_CONTROLS)
		.map(([name, what]) => `| \`[data-control="${name}"]\` | ${what} |`)
		.join("\n");
}

function tokenTable() {
	return Object.entries(UI_TOKENS)
		.map(([name, what]) => `| \`${name}\` | ${what} |`)
		.join("\n");
}

const STYLES_SECTION = `## User styles

A user style is a CSS file in \`styles/\` (for example \`styles/compact.css\`). Every \`.css\` file there is added to the app's page, in name order, and reloads the moment it is saved.

Target only the stable hooks below. Class names and markup change every day; these do not.

### Regions

| Selector | What it is |
| --- | --- |
${regionTable()}

### Controls

Single controls inside the regions. Style them, hide them, or move them.

| Selector | What it is |
| --- | --- |
${controlTable()}

Moving controls: where controls share a row, CSS \`order\` moves them.
- The new-chat composer's toolbar is one row: everything is order 0 at the left, free room is order 1, Stop and Send are order 2 at the right. Model picker next to Send: \`[data-control="model-picker"] { order: 2; }\`. Send first: \`[data-control="send"] { order: -1; }\`.
- In an open chat the composer is a grid with areas \`attach input harness fast send\` on \`[data-control="composer-box"]\`; reorder with \`grid-template-areas\` there (keep every area name).
- A thread row's title, meta and actions sit in \`[data-slot="thread-row"]\`; hide a badge with \`[data-control="thread-badge"][data-meta="model"] { display: none; }\`.
- Right-panel tabs carry \`data-tab\` (\`files\`, \`diff\`, \`terminal\`, ...), so one tab can be styled or hidden.
- Every Super agent row and thread row carries \`data-project-id\` and \`--project-order\` (1, 2, 3, ...: one number for each project), so a style can sort, colour or group rows by project, for any number of projects. The sidebar grouped by project, each Super agent on top of its threads:

\`\`\`css
${GROUP_BY_PROJECT_CSS}
\`\`\`

The check window \`look\` and \`inspect\` use may list fewer projects than the person has (not those on this computer). A style like this one still covers them all.

### Tokens

Set these on \`:root\` (or on a region). Unset, each keeps the built-in look.

| Variable | What it changes |
| --- | --- |
${tokenTable()}

### While the agent works

While a turn runs in the open chat, the page's root has \`data-agent-turn="running"\`, so a style can react with CSS alone:

\`\`\`css
:root[data-agent-turn="running"] [data-slot="composer"] { box-shadow: 0 0 0 1px var(--app-accent); }
\`\`\`

### Example

\`\`\`css
/* styles/compact.css */
:root {
	--app-row-height: 26px;
	--app-font-size: 12px;
}
[data-slot="sidebar"] {
	--app-sidebar-bg: #0d1117;
}
\`\`\``;

/** First in the guide: everything there is to draw with, as facts. Which to use is the agent's choice. */
const DRAWING_SECTION = `## What you have to draw with

All of this is there for you, for any request; use what you want.

- **Dithering shader**, built in, moving, on the GPU. In a mod's page: \`<script src="ytimesy/shaders.js"></script>\`, then \`ytimesyShaders.mount(element, "dithering", { colorBack, colorFront, shape, type, size, speed })\` (see "Scenes and pixel art").
- **Your own drawing** in a mod's page: canvas 2D, WebGL and WebGL2 with your own shaders, inline SVG, CSS (see "What the sandbox allows").
- **Scenes** behind the whole app (a \`background\` mod) or behind one region (its \`background-image\`) (see "Behind a region or the whole app").
- **Pixel art** from SVG, a small canvas or CSS alone (see "Pixel art in CSS, SVG and canvas").
- **Fonts**: any font embedded as a \`data:\` URL, for the whole app or one region (see "Themes").
- **Colour and shape**: two base colours that set every neutral, a light look, corners, shadows, code and terminal colours, the logo's five facets (see "Themes").
- **Motion**: CSS animation, and pages that react to \`message.sent\`, \`turn.started\` and \`turn.finished\` (see "While the agent works"; events are in "window.ytimesy").
- **Parts**: your own thread list, new-thread screen, file viewer, diff or code block (see "Parts").
- **New places**: panels, sidebar sections, full pages, overlays, blocks in replies (see "Slots").`;

/** What the app is made of: facts the agent cannot see from the folder. */
const APP_SECTION = `## What the app is made of

You have good taste and all of CSS, SVG and canvas. Make the change as good as you can imagine, as bold or as quiet as the request asks.

### Layers and which ones hide a scene

The page is painted bottom to top. A \`background\` mod (a page drawn behind everything) shows only where every layer over it is see-through.

| Layer | Painted by | Built-in |
| --- | --- | --- |
| page root (\`html\`) | \`--app-bg\` | opaque \`#080808\` |
| the chat page (\`.workspace-main\`, \`.welcome-panel\`) | \`--app-bg\`, once a background mod runs | opaque |
| \`[data-slot="sidebar"]\` | \`--app-sidebar-bg\` | opaque \`#0a0a0a\` (translucent on macOS: \`rgba(10,10,10,.55)\` over the window) |
| \`[data-slot="right-panel"]\` | \`--app-panel-bg\` | opaque |
| \`[data-slot="composer"] .session-composer\` | \`--app-composer-bg\` | opaque \`#1a1a1a\` |
| rows, menus, cards, code chips | \`--list-*\`, \`--menu-bg\`, \`--app-surface\` | mostly see-through or tinted |

\`transparent\` or an \`rgba()\` value in a token lets what is below show. Any element can also carry its own \`background-image\` (gradients, \`data:\` URLs), so a scene can live on the sidebar itself, with no background mod.

### Row text and icons

The sidebar's nav items (\`.sidebar-nav-item\`), thread rows (\`.sidebar-chat\`), headings and icons take their colours from \`--list-text-strong\` (follows \`--app-text\`), \`--list-text-secondary\`, \`--list-text-muted\`, \`--list-heading-color\`, \`--list-icon-color\`, \`--list-hover-bg\` and \`--list-selected-bg\`. \`--list-text-secondary\`, the icon colour, hover and selected derive from \`--app-ink\` and \`--app-canvas\`; setting \`--app-text\` alone leaves nav labels at the built-in grey. Set any of them on \`[data-slot="sidebar"]\` to change the sidebar only.

### What you can ask the app

\`inspect\` answers from the running page: \`{ point: { x, y } }\` lists every element at that point from top to bottom (classes, \`data-*\`, box, computed background and image, opacity, z-index, the token a colour matches) and marks the opaque layers; \`{ selector }\` gives matches with computed styles; with no input it returns the app map (regions, selectors, tokens). \`look\` returns pictures of chat, sidebar, right-panel, settings and narrow, with and without your change. Both are optional.

### What the sandbox allows

A mod page and a style run offline: no network, \`data:\` URLs for images and fonts, capabilities from the manifest (below). Pages draw with CSS, inline SVG, canvas 2D and WebGL. Live data (PR checks, git, tests, builds) comes from a full-access plugin on this computer that a panel mod shows; the person turns on "Allow full-access plugins" first. Say when data is a placeholder.`;

const RULES_SECTION = `## Safety net

- Write only inside this folder; the app itself is not yours to edit.
- Each of your turns is saved as one version. The person sees before and after pictures with Keep and Undo, and can restore any version from Settings, Mods.
- After a change the app checks the page and puts what it found in the result of your write and of \`look\` (for example "Send is no longer clickable", "page error: ...", "text X reads at 1.2:1 on its background", measured on the pixels behind the text). These are notes; you decide what to do with them.
- If the page is broken when your turn ends (a page error, the app not on screen, a key control unusable), the app puts the last good version back and tells the person why. Safe mode (Help menu, Option-Shift-Command-S or Ctrl+Alt+Shift+S, or \`--safe-mode\`) turns everything off.`;

/** Sections the mod API adds (tier B) and the plugin API (tier C). */
export type GuideSection = { readonly title: string; readonly body: string };

export function modsGuideFiles(extra: readonly GuideSection[] = []) {
	const sections = [
		DRAWING_SECTION,
		STYLES_SECTION,
		APP_SECTION,
		...extra.map((section) => `## ${section.title}\n\n${section.body}`),
		RULES_SECTION,
	].join("\n\n");
	const agents = `# Customizations for ytimesy

This folder holds the person's changes to the ytimesy app. The app watches it and applies every saved file live. \`${SKILL_PATH}\` has the app's layers, hooks and tokens, the mods API and drawing recipes.

${DRAWING_SECTION}

${RULES_SECTION}
`;
	const skill = `---
name: customize-ytimesy
description: How to change the ytimesy app for the person: user styles (CSS on stable regions and tokens), and mods. Read before writing anything in this folder.
---

# Customize ytimesy

${sections}
`;
	return [
		{ path: "AGENTS.md", text: agents },
		{ path: SKILL_PATH, text: skill },
	];
}

const SLOT_HELP: Record<(typeof MOD_SLOT_TYPES)[number], string> = {
	"panel.tab": "A tab in the right panel showing `entry` (an HTML file).",
	"sidebar.section":
		"A titled section in the sidebar showing `entry`, sized to its content (400 px at most).",
	"composer.action":
		"A button next to the message box; a click is an `action` event `{ slot }` in `main`.",
	"composer.command":
		"A slash command `/name`; running it is a `command` event `{ name, argument }` in `main`.",
	"message.action":
		"A button on each finished reply; a click is an `action` event `{ slot, message: { id, text } }` in `main`.",
	"status.item":
		"Short text next to the model picker, set from `main` with `ytimesy.status.set(slotId, text)` (40 characters).",
	theme:
		'A CSS file (`entry`) added to the app\'s page: use the regions and tokens above. `"scheme": "light"` (api 2) turns on the built-in light look; see Themes.',
	...SURFACE_SLOT_HELP,
	background:
		"A page (`entry`) drawn behind the whole app: seen, never clicked. One at a time. Pair it with a `theme` that makes the regions see-through (for example `--app-bg: transparent`).",
	part: "Draws a built-in part its own way (`part`, `entry`, `mode`): see Parts below.",
};

/** Themes: the base colours, the light look, fonts, code and terminal colours. */
export const THEME_SECTION: GuideSection = {
	title: "Themes",
	body: `A theme is a mod with a \`theme\` slot: one CSS file the app adds to its page.

- **Two base colours.** \`--app-canvas\` (background) and \`--app-ink\` (text) set every neutral at once: backgrounds, surfaces, borders, hovers, secondary text. Add \`--app-accent\` and you have a full theme. Any single token you set (for example \`--app-sidebar-bg\`) still wins over the derived one.
- **Light themes.** Add \`"scheme": "light"\` to the theme slot and \`"api": 2\` to \`mod.json\`. The app switches to its built-in light look, so the theme only sets its colours; never write light overrides for the app's own parts.
- **Fonts.** \`--app-font\` and \`--app-font-mono\`. A web font must be embedded in the CSS: \`@font-face { font-family: "Name"; src: url(data:font/woff2;base64,...) format("woff2"); }\`. Nothing in a theme may load from the web: \`@import\` and every \`url()\` that is not \`data:\` are removed.
- **Code colours.** \`--app-code-bg\`, \`--app-code-text\`, \`--app-code-comment\`, \`--app-code-keyword\`, \`--app-code-string\`, \`--app-code-number\`, \`--app-code-function\`, \`--app-code-type\`, \`--app-code-variable\`.
- **Terminal colours.** \`--app-terminal-bg\`, \`--app-terminal-text\` and \`--app-ansi-0\` to \`--app-ansi-15\`; a terminal picks them up when it opens.
- **Shape.** \`--app-radius\` (rows), \`--app-radius-lg\` (menus, popovers, cards), \`--app-shadow\` (menus and popovers).
- **The logo.** \`--app-mark-1\` to \`--app-mark-5\` are the Y's five facets, from the main body to the highlight. \`--app-mark-ink\` is the word "times" and the Y² outline. Set the five together. One colour on all five flattens the mark.
- **Mod pages follow the theme.** Each mod frame gets the resolved \`--app-bg\`, \`--app-text\`, \`--app-text-muted\`, \`--app-accent\`, \`--app-surface\`, \`--app-border\`, \`--app-font\`, \`--app-font-mono\`, \`--app-radius\` and \`color-scheme\`, updated live. Style mod pages with these variables, never fixed colours.
- **Contrast.** Settings, Mods shows the running theme's contrast against WCAG AA (4.5:1 for text, 3:1 for the accent).

\`\`\`json
{ "id": "calm-light", "name": "Calm light", "version": "1.0.0", "api": 2,
  "slots": [{ "type": "theme", "id": "theme", "title": "Calm light", "entry": "theme.css", "scheme": "light" }] }
\`\`\`

\`\`\`css
/* theme.css */
:root {
	--app-canvas: #f7f5f0;
	--app-ink: #26241f;
	--app-accent: #2d6a62;
	--app-code-keyword: #a3374a;
	--app-code-string: #3f6b2a;
}
\`\`\``,
};

/** Scenes, pixel art and the worked sidebar example. */
export const SHADERS_SECTION: GuideSection = {
	title: "Scenes and pixel art",
	body: `A scene is any picture you draw into the app: a gradient sky, a pixel castle, a deep sea. It can live on one region (a \`background-image\` on \`[data-slot="sidebar"]\`), or behind the whole app as a \`background\` mod.

### Behind a region or the whole app

- **On one element:** \`background-image\` takes several layers (gradients, \`data:\` SVG or PNG), each with its own \`background-size\`, \`background-position\` and \`background-repeat\`. The element's token must be a plain colour or \`transparent\`, or its own \`background\` shorthand replaces your layers.
- **Behind everything:** a \`background\` mod draws a page behind the app (fixed, no clicks). It shows through a layer only when that layer is see-through: set \`--app-bg\`, \`--app-sidebar-bg\`, \`--app-panel-bg\` or \`--app-composer-bg\` to \`transparent\` or an \`rgba()\` colour. \`inspect\` at a point lists the layers over it and marks the opaque ones; clear those and the scene appears.
- **Room for art:** a background is drawn under a region's rows and text, so detailed art there runs behind the words. The sidebar is a column: its list scrolls and takes the free height, and the account row is last. \`padding-bottom\` (or \`padding-top\`) on \`[data-slot="sidebar"]\` keeps a strip with no rows in it, and art of that height at \`center bottom\` stays clear of them. Plain texture (sky, stars, a gradient) can fill the rest.
- **Dithering:** the app ships a two-colour dithering shader for a mod's page (a \`background\` or a panel). It moves on the GPU, needs no network and takes your colours:

\`\`\`html
<div id="art" style="position:fixed;inset:0"></div>
<script src="ytimesy/shaders.js"></script>
<script>
ytimesyShaders.mount(document.getElementById("art"), "dithering", {
	colorBack: "#f3ead7", colorFront: "#e4502e", shape: "wave", type: "4x4", size: 3, speed: 0.4,
});
</script>
\`\`\`

  Settings: ${SHADER_HELP.dithering}; \`speed\` (0 is still) and \`scale\`. One per page. Any other art is yours to draw: CSS, SVG, a 2D canvas or WebGL.
- Set motion still when \`matchMedia("(prefers-reduced-motion: reduce)").matches\`. Size a \`<canvas>\` when the window resizes, not on every frame.

### Pixel art in CSS, SVG and canvas

- Crisp scaling: \`image-rendering: pixelated\` on images, canvases and \`background-image\` layers; \`shape-rendering="crispEdges"\` on SVG.
- SVG rect grid: \`<svg viewBox="0 0 16 12" xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges"><rect x="3" y="2" width="1" height="1" fill="#fc3"/>...</svg>\` as a \`data:image/svg+xml\` URL (encode \`#\` as \`%23\`), sized with \`background-size: 96px auto\`: one rect is one art pixel.
- \`box-shadow\` sprite: a 4 px square whose shadows are the other pixels, \`box-shadow: 4px 0 #fc3, 8px 0 #fc3, 0 4px #c63;\`.
- Small canvas scaled up: a 64x48 canvas drawn with \`fillRect\`, shown with \`width: 256px; image-rendering: pixelated\`; \`canvas.toDataURL()\` turns it into a tile.
- Tiles: hard-stop gradients give bricks, checks and stripes, \`linear-gradient(90deg, #0004 2px, #0000 2px)\` with \`background-size: 16px 16px\`; a \`data:\` SVG tile repeated with \`background-repeat: repeat\` gives stars, grass or water.
- Pixel text: embed a font as a \`data:\` URL; without one, a bold \`ui-monospace\`, upper case, with \`letter-spacing\` and a hard \`text-shadow: 2px 2px 0 #000\`.

### A worked sidebar: pixel RPG

\`styles/pixel-rpg.css\` makes the sidebar a night-sky castle map with golden labels. Every other region keeps its look.

\`\`\`css
[data-slot="sidebar"] {
	--app-sidebar-bg: #1a1033;
	--app-font: ui-monospace, "SF Mono", Menlo, monospace;
	--app-radius: 0px;
	--list-text-strong: #fff2b8;
	--list-text-secondary: #e6d9ff;
	--list-text-muted: #b9a5e8;
	--list-heading-color: #ffd34d;
	--list-icon-color: #ffd34d;
	--list-hover-bg: #3b2578;
	--list-selected-bg: #5a35a8;
	background-color: #1a1033;
	background-image:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 14' shape-rendering='crispEdges'%3E%3Crect x='0' y='12' width='24' height='2' fill='%232d6a3a'/%3E%3Crect x='9' y='4' width='6' height='8' fill='%238a7fb0'/%3E%3Crect x='9' y='2' width='2' height='2' fill='%238a7fb0'/%3E%3Crect x='13' y='2' width='2' height='2' fill='%238a7fb0'/%3E%3Crect x='11' y='8' width='2' height='4' fill='%231a1033'/%3E%3Crect x='10' y='5' width='1' height='1' fill='%23ffd34d'/%3E%3Crect x='13' y='5' width='1' height='1' fill='%23ffd34d'/%3E%3C/svg%3E"),
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32' shape-rendering='crispEdges'%3E%3Crect x='4' y='6' width='1' height='1' fill='%23fff2b8'/%3E%3Crect x='19' y='3' width='1' height='1' fill='%23fff'/%3E%3Crect x='26' y='15' width='1' height='1' fill='%23fff2b8'/%3E%3Crect x='11' y='22' width='1' height='1' fill='%23fff'/%3E%3C/svg%3E"),
		linear-gradient(#1a1033, #3a1d6e);
	background-repeat: no-repeat, repeat, no-repeat;
	background-size: 192px auto, 96px 96px, 100% 100%;
	background-position: center bottom, 0 0, 0 0;
	image-rendering: pixelated;
	/* The castle's own strip (192x112): the list ends above it. */
	padding-bottom: 120px;
}
[data-slot="sidebar"] .sidebar-nav-item,
[data-slot="sidebar"] .sidebar-chat {
	border: 2px solid transparent;
	text-transform: uppercase;
	letter-spacing: 0.04em;
}
[data-slot="sidebar"] .sidebar-nav-item[aria-current="page"] {
	border-color: #ffd34d;
}
\`\`\`

The same idea behind the whole app is a \`background\` mod (a \`scene.html\` drawn with a canvas or SVG) plus a theme that makes the layers over it see-through. A complete example, folder \`${SHADER_EXAMPLE_ID}/\` (a deep sea with light shafts and drifting particles):

\`\`\`json
${SHADER_EXAMPLE_FILES["mod.json"]?.trim()}
\`\`\`

\`\`\`html
<!-- scene.html -->
${SHADER_EXAMPLE_FILES["scene.html"]?.trim()}
\`\`\`

\`\`\`css
/* theme.css */
${SHADER_EXAMPLE_FILES["theme.css"]?.trim()}
\`\`\``,
};

/** The mod API (tier B) for the guide: manifest, slots, capabilities, the frame API and an example. */
export const MOD_API_SECTIONS: readonly GuideSection[] = [
	{
		title: "Mods",
		body: `A mod is a folder here with a \`mod.json\`. Its pages and code run in a sandboxed frame with no network and no access to the app, except through \`window.ytimesy\`, and only for the capabilities its manifest lists. The folder name must equal the mod's \`id\`. Saving a file reloads the mod at once.

### mod.json

\`\`\`json
{
	"id": "pr-checklist",
	"name": "PR checklist",
	"version": "1.0.0",
	"api": ${MOD_API_VERSION},
	"description": "One line.",
	"capabilities": ["storage"],
	"net": [],
	"data": [],
	"main": "main.js",
	"events": [],
	"slots": [{ "type": "panel.tab", "id": "list", "title": "Checklist", "entry": "panel.html" }]
}
\`\`\`

- \`api\` is ${MOD_API_VERSION} for a new mod (1 still loads, without the API 2 slots, parts and a theme's light scheme). \`main\` is needed by actions, commands, menu entries, status items, thread badges and events.
- A button slot (\`composer.action\`, \`message.action\`) may set \`"icon"\` to one of ${MOD_ICONS.map((icon) => `\`${icon}\``).join(", ")}.
- Paths are relative to the mod's folder. A page may use \`<script src="x.js">\` and \`<link rel="stylesheet" href="x.css">\` for its own files; nothing loads from the web.

### Slots

| type | what it is |
| --- | --- |
${MOD_SLOT_TYPES.map((type) => `| \`${type}\` | ${SLOT_HELP[type]} |`).join("\n")}

### Capabilities

Ask only for what the mod needs; the person sees this list before installing. Data only this computer can reach (the person's signed-in \`gh\`, a local service, live status) is not for \`net\` and tokens: use a plugin that publishes it and a panel that shows it (section "Live data").

| capability | allows |
| --- | --- |
${Object.entries(MOD_CAPABILITY_LABELS)
	.map(([name, label]) => `| \`${name}\` | ${label} |`)
	.join("\n")}

### window.ytimesy (every call returns a promise; a refused call rejects with the reason)

- \`ytimesy.chat.read()\`: \`{ chatId, title, messages: [{ role, text, usage? }], tools: [{ turn, name, status, target?, additions?, deletions? }] }\` (chat.read; \`tools\` are the agent's tool calls, \`turn\` the index of the person's message that began them)
- \`ytimesy.composer.insert(text)\` (composer.insert)
- \`ytimesy.chat.send(text)\`: asks the person first; \`{ sent }\` (chat.send)
- \`ytimesy.storage.get(key)\`, \`.set(key, value)\`, \`.remove(key)\`: strings, 256 KB per mod (storage)
- \`ytimesy.net.fetch(url, { method, headers, body })\`: https to a host in \`net\`, after the person allows it once; \`{ status, text }\` (net)
- \`ytimesy.status.set(slotId, text)\`
- \`ytimesy.data.get(pluginId, key)\`, \`.subscribe(pluginId, key, cb)\`, \`.call(pluginId, name, args)\`: live data from a full-access plugin the mod lists in \`data\` (data.read; see "Live data" below)
${SURFACE_GUIDE.api}
- \`ytimesy.on(name, handler)\`: turn events, when listed in \`events\`, reach \`main\` and the mod's pages: ${MOD_EVENTS.map((event) => `\`${event}\``).join(", ")} (\`turn.finished\` carries \`{ chatId, usage }\`). Always delivered to \`main\`: \`command\` and \`action\` for the mod's own slots. Every frame hears \`theme\`.
- Theme: every page gets the app's live \`--app-*\` tokens as CSS variables (colours, fonts, and any extra \`--app-*\` a style sets on \`:root\`), so \`color: var(--app-accent)\` follows the person's theme. \`ytimesy.on("theme", tokens => ...)\` hears each change (for a canvas).

${SURFACE_GUIDE.sections}

### Safety net

- A mod that throws while loading, or three times in a minute, goes back to its last working version by itself.
- Catch errors from refused calls; an uncaught one counts as a crash.
- Keep pages light: they share the app's window.`,
	},
	{
		title: "Parts: draw a built-in part your own way",
		body: `A \`part\` slot (api 2) draws one of the app's own parts instead of the built-in one. The page runs in the same sandbox as any mod page. The app hands it the data it shows, and the page asks the app to open things; it never reaches the app directly.

| part | what it draws | needs | input (\`ytimesy.part.onInput\`) |
| --- | --- | --- | --- |
| \`thread-list\` | The sidebar's thread rows (search, filter and the + button stay) | \`threads.read\` | \`{ selectedId, threads: [{ id, title, project, status, updatedAt, pinned, selected, model, branch }] }\` (status: \`needs-you\`, \`working\`, \`done\`) |
| \`new-thread\` | The new-thread screen above the composer | none (\`threads.read\` adds \`recent\`) | \`{ project, recent? }\` |
| \`file-viewer\` | Preview of files by extension (\`"extensions": ["csv"]\`); Code still opens the editor | \`files.read\` | \`{ path, name, extension, text, truncated }\` |
| \`diff\` | One changed file's diff in Changes | \`files.read\` | \`{ path, change, additions, deletions, hunks: [{ oldStart, newStart, lines: [{ kind: "add" \\| "del" \\| "ctx", text, oldNumber, newNumber }] }], truncated }\` |
| \`code-block\` | Code blocks of a language in replies (\`"languages": ["mermaid"]\`) | none | \`{ language, code }\` |

\`\`\`json
{ "type": "part", "id": "list", "title": "Focus list", "part": "thread-list", "entry": "list.html", "mode": "replace" }
\`\`\`

- \`mode\`: \`"replace"\` (default) hides the built-in part once your page has loaded; \`"decorate"\` keeps it and shows your page above it.
- Your page gets the input once it loads and again on every change: \`ytimesy.part.onInput((input) => draw(input))\`. Draw everything from it; keep no copy that can go stale.
- App actions: \`ytimesy.app.openThread(id)\` (threads.read), \`ytimesy.app.openFile(path)\` (files.read), \`ytimesy.threads.list()\` (threads.read), \`ytimesy.composer.insert(text)\` (composer.insert).
- The person picks which mod draws each part in Settings, Mods (Built-in is always there). Until they pick, the first mod that offers it draws it.
- If your page throws or does not load in 10 seconds, the built-in part shows again at once, with its state kept. Safe mode turns every part off.
- Size: a page is as tall as its content (thread list and diff up to 2000 px, code blocks 800, new thread 720); a file viewer fills the panel, so make your page scroll itself (\`html, body { height: 100% }\`).
- Use the theme tokens (\`var(--app-text)\`, \`var(--app-accent)\`, ...) so the part matches the app.
- The composer can't be replaced: it owns the draft, attachments, mentions, commands, the model and Send, and typing must stay in the page itself. Add composer actions or commands instead.`,
	},
	THEME_SECTION,
	SHADERS_SECTION,
];

/** Full-access plugins (tier C, desktop only): written only when the person asks for one. */
export const PLUGIN_API_SECTIONS: readonly GuideSection[] = [
	{
		title: "Full-access plugins (desktop only)",
		body: `Write a plugin only when the person asks for something a mod cannot do: a tool for the agent, a hook on turns, or a local service. A plugin is Node code with full access to this computer. It runs in a process of its own, and never before the person approves it: after you write its files, call \`app_customize\` with action \`approve_plugin\` and the plugin's folder. A card in the chat asks the person to Approve (or Decline, or Always approve plugins) and the call waits for the answer: \`approved\` (the plugin is running) or \`declined\` (it is written but does not run: say so and offer what they can do). Changing a plugin that was approved asks again, so call \`approve_plugin\` again after every change. The person can also review and revoke plugins in Settings, Mods ("Allow full-access plugins").

\`mod.json\`:

\`\`\`json
{ "id": "test-runner", "name": "Test runner", "version": "1.0.0", "api": ${MOD_API_VERSION}, "kind": "plugin", "node": "plugin.js", "description": "One line." }
\`\`\`

\`plugin.js\` (CommonJS):

\`\`\`js
exports.activate = (ytimesy) => {
	ytimesy.tools.register({
		name: "run_tests", // lower case, digits and underscores
		description: "What the agent gets from it.",
		inputSchema: { type: "object", properties: {} },
		run: async (input, context) => "text for the agent", // context.cwd: the chat's folder
	});
	ytimesy.hooks.on("turn.finished", ({ chatId, outcome }) => {});
};
\`\`\`

- Hooks: \`turn.started\` \`{ chatId }\`, \`turn.finished\` \`{ chatId, outcome }\`.
- The agent sees a tool as \`plugin_<id>_<name>\`.
- Limits: start in 10 s, a tool answers in 120 s, a hook in 5 s. A plugin that crashes or hangs is stopped; the app and the other plugins keep running.
- Use only Node's built-in modules; there is no npm install here.`,
	},
	{
		title: "Live data: a plugin that publishes + a panel that shows it",
		body: `When a panel must show something that changes and only this computer can fetch (a pull request's checks, a build, a local service), use two parts: a plugin that gets the data and publishes it, and a mod whose panel shows it. The panel stays in the sandbox; the plugin has the access. Tell the person in one line that a plugin is needed and that a card will ask them to approve it, then call \`app_customize\` with action \`approve_plugin\` for the plugin's folder (after the plugin and the panel are written) and wait for \`approved\` or \`declined\`. The panel shows "plugin not allowed" until it is approved. Changing a plugin that was approved asks again: call \`approve_plugin\` again. Desktop only: on the web the panel gets "needs the desktop app".

Plugin (\`ytimesy.data\`):
- \`ytimesy.data.publish(key, json)\`: the latest value per key, JSON only, 256 KB at most, 10 a second at most. A key (and a handler name) is letters, digits, dots, dashes, underscores, starting with a letter or digit (64 at most). Publishing throws on a bad key, too large or not JSON.
- \`ytimesy.data.handle(name, async (args) => json)\`: a button in the panel calls it (\`ytimesy.data.call\`); same 120 s limit as a tool; the answer is JSON up to 256 KB.
- An error nothing catches stops the plugin: catch errors from commands and publish them as data (\`{ error }\`) so the panel can show them.
- When the plugin stops, crashes or is switched off, or in safe mode, its data is gone.

Panel (the mod lists the plugin): \`"capabilities": ["data.read"], "data": ["pr-checks"]\` in its \`mod.json\`.
- \`ytimesy.data.subscribe(pluginId, key, cb)\` returns a function that stops it. The last value comes at once (also after a reload), then each new one. \`cb\` gets \`{ ok: true, value, at }\` or \`{ ok: false, code, message }\`.
- \`ytimesy.data.get(pluginId, key)\` resolves \`{ value, at }\` or \`null\`; \`ytimesy.data.call(pluginId, name, args)\` resolves the handler's JSON. Both reject with an error that has a \`code\`.
- codes: ${MOD_DATA_CODES.map((code) => `\`${code}\``).join(", ")}. Show \`message\` to the person for every code, and draw something sensible for \`no-data\` (nothing published yet) and for \`plugin-not-allowed\` or \`plugin-not-running\` (say what to do) instead of a blank page.

\`pr-checks/mod.json\`: \`{ "id": "pr-checks", "name": "PR checks", "version": "1.0.0", "api": ${MOD_API_VERSION}, "kind": "plugin", "node": "plugin.js", "description": "Live checks of open pull requests." }\`

\`pr-checks/plugin.js\`:

\`\`\`js
const { execFile } = require("node:child_process");
const run = () => new Promise((resolve) => execFile("gh", ["pr", "list", "--json", "number,title"], { cwd: process.env.HOME, timeout: 20000 }, (error, out) => {
	try { resolve(error ? { error: String(error.message).slice(0, 200) } : { prs: JSON.parse(out) }); } catch (e) { resolve({ error: "unreadable answer" }); }
}));
exports.activate = (ytimesy) => {
	const tick = async () => ytimesy.data.publish("prs", await run());
	tick();
	setInterval(tick, 30000);
	ytimesy.data.handle("refresh", async () => { await tick(); return { refreshed: true }; });
};
\`\`\`

\`pr-panel/mod.json\`: \`{ "id": "pr-panel", "name": "PR panel", "version": "1.0.0", "api": ${MOD_API_VERSION}, "capabilities": ["data.read"], "data": ["pr-checks"], "slots": [{ "type": "panel.tab", "id": "prs", "title": "PRs", "entry": "panel.html" }] }\`

\`pr-panel/panel.html\`:

\`\`\`html
<button id="refresh">Refresh</button>
<div id="out" style="white-space:pre-wrap">Waiting for the plugin...</div>
<script>
const out = document.getElementById("out");
ytimesy.data.subscribe("pr-checks", "prs", (update) => {
	if (!update.ok) { out.textContent = update.message; return; }
	if (update.value.error) { out.textContent = "Could not read pull requests: " + update.value.error; return; }
	out.textContent = update.value.prs.length ? update.value.prs.map((pr) => "#" + pr.number + " " + pr.title).join("\\n") : "No open pull requests.";
});
document.getElementById("refresh").onclick = () => ytimesy.data.call("pr-checks", "refresh").catch((error) => { out.textContent = error.message; });
</script>
\`\`\`

The panel's quality rules (look, self-check) apply as for any mod change: use the theme tokens and check the empty, error and loaded states.`,
	},
];
