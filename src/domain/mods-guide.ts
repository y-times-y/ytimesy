import { MOD_DATA_CODES } from "./mod-data";
import {
	MOD_API_VERSION,
	MOD_CAPABILITY_LABELS,
	MOD_EVENTS,
	MOD_ICONS,
	MOD_SLOT_TYPES,
} from "./mod-manifest";
import { SHADER_EXAMPLE_FILES, SHADER_EXAMPLE_ID } from "./mod-shader-example";
import { SURFACE_GUIDE, SURFACE_SLOT_HELP } from "./mod-surface-guide";
import { UI_CONTROLS, UI_REGIONS, UI_TOKENS } from "./ui-regions";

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

/** The taste brief: a change must look designed, not only pass the checks. */
const DESIGN_SECTION = `## Design brief (follow it for every visual change)

- **Keep the app's scales.** Spacing in steps of 4 px (4, 8, 12, 16, 24); row height 34 px by default (26 px is compact, 40 px is roomy). Type sizes: 12, 13 (lists and menus), 14 (messages), 16 and 20 for titles. Change a size by moving along these scales, never to odd values like 15.5 px.
- **At most 2 accent colours,** used for focus, links and the selected row. Everything else comes from the background, surface, border and text tokens. Pick backgrounds and text first; accents last.
- **One corner radius** for rows, cards, buttons and the composer (\`--app-radius\`, 8 px by default). Do not mix square and round corners.
- **Meet contrast.** Text and buttons at 4.5:1 or more against what is behind them, including the selected and hovered rows and muted text. Large text (24 px, or 18.66 px bold) at 3:1.
- **Change few things well.** Prefer tokens over new rules; keep the layout, icons and controls where they are unless the request is about them.
- **Check before you finish.** Call \`look\` on the screens your change touches and compare the pictures with the request: does it read as asked (calm, compact, high contrast, ...), are the sidebar, chat and composer consistent with each other, and does anything look accidental? Fix what does not.
- **End with one line:** what you changed and why it looks right for the request.`;

const RULES_SECTION = `## Rules

- Write only inside this folder. Never edit the app itself.
- One change per request; keep files small and readable.
- **Look at your work.** Call the \`look\` tool after every change and again before you finish: the app does not let a turn that changed something end until you have looked after your last edit. For a theme, a scene or a new panel it then asks you once to compare the picture with the request and fix three visible flaws. \`look\` shows the app on this computer, with and without your change (screens: chat, sidebar, right-panel, settings, narrow).
- **The self-check.** After each change the app checks itself and tells you what your change broke: text contrast (WCAG AA, 4.5:1), the key controls (Send/Stop, the model picker, the place toggle, the sidebar toggle, Settings, the Customize box, safe mode) visible, not covered, not squeezed, and clickable, no cut-off or overlapping text, no missing glyphs in your fonts, no page errors, and a narrow window. Fix every finding. You cannot finish while it fails; after 3 failed attempts the app puts the last good version back by itself and tells the person why.
- Each of your turns is saved as one version, so the person can undo it from Settings, Mods. They see before and after pictures with Keep and Undo.
- If something breaks, the app goes back to the last working version by itself, and safe mode (Help menu, Option-Shift-Command-S or Ctrl+Alt+Shift+S, or \`--safe-mode\`) turns everything off.`;

/** Sections the mod API adds (tier B) and the plugin API (tier C). */
export type GuideSection = { readonly title: string; readonly body: string };

export function modsGuideFiles(extra: readonly GuideSection[] = []) {
	const sections = [
		STYLES_SECTION,
		DESIGN_SECTION,
		...extra.map((section) => `## ${section.title}\n\n${section.body}`),
		RULES_SECTION,
	].join("\n\n");
	const agents = `# Customizations for ytimesy

This folder holds the person's changes to the ytimesy app. The app watches it and applies every saved file live. Read \`${SKILL_PATH}\` completely before changing anything.

${RULES_SECTION}

${DESIGN_SECTION}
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
	body: `A theme is a mod with a \`theme\` slot: one CSS file the app adds to its page. Set tokens; target regions only when a token cannot do it.

- **Two base colours.** \`--app-canvas\` (background) and \`--app-ink\` (text) set every neutral at once: backgrounds, surfaces, borders, hovers, secondary text. Add \`--app-accent\` and you have a full theme. Any single token you set (for example \`--app-sidebar-bg\`) still wins over the derived one.
- **Light themes.** Add \`"scheme": "light"\` to the theme slot and \`"api": 2\` to \`mod.json\`. The app switches to its built-in light look, so the theme only sets its colours; never write light overrides for the app's own parts.
- **Fonts.** \`--app-font\` and \`--app-font-mono\`. A web font must be embedded in the CSS: \`@font-face { font-family: "Name"; src: url(data:font/woff2;base64,...) format("woff2"); }\`. Nothing in a theme may load from the web: \`@import\` and every \`url()\` that is not \`data:\` are removed.
- **Code colours.** \`--app-code-bg\`, \`--app-code-text\`, \`--app-code-comment\`, \`--app-code-keyword\`, \`--app-code-string\`, \`--app-code-number\`, \`--app-code-function\`, \`--app-code-type\`, \`--app-code-variable\`.
- **Terminal colours.** \`--app-terminal-bg\`, \`--app-terminal-text\` and \`--app-ansi-0\` to \`--app-ansi-15\`; a terminal picks them up when it opens.
- **Shape.** \`--app-radius\` (rows), \`--app-radius-lg\` (menus, popovers, cards), \`--app-shadow\` (menus and popovers).
- **The logo.** \`--app-mark-1\` to \`--app-mark-5\` are the Y's five facets, from the main body to the highlight. \`--app-mark-ink\` is the word "times" and the Y² outline. Set the five together. One colour on all five flattens the mark.
- **Mod pages follow the theme.** Each mod frame gets the resolved \`--app-bg\`, \`--app-text\`, \`--app-text-muted\`, \`--app-accent\`, \`--app-surface\`, \`--app-border\`, \`--app-font\`, \`--app-font-mono\`, \`--app-radius\` and \`color-scheme\`, updated live. Style mod pages with these variables, never fixed colours.
- **Contrast.** Settings, Mods shows the running theme's contrast and warns below WCAG AA (4.5:1 for text, 3:1 for the accent). Fix every warning before you finish.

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

/** Shader and art backgrounds for visual themes and scenes. */
export const SHADERS_SECTION: GuideSection = {
	title: "Scenes: shader and art backgrounds",
	body: `When the request is a visual theme or a scene ("pixel RPG", "deep sea", "paper and ink", "synthwave"), colours and fonts alone read as a recolour. Give it a scene: a \`background\` mod that draws behind the app, plus a \`theme\` whose regions stay readable on top. The same mod can hold both.

- **Draw the scene with CSS and a canvas.** WebGL shader scenes are not reliable yet (the shader can leave the whole background blank), so do not use the app's shader bundle (\`ytimesyShaders\`, \`ytimesy/shaders.js\`) and do not write your own WebGL. Build the scene from CSS gradients (a base field plus a translucent overlay), inline SVG and a 2D \`<canvas>\`. Set the motion to calm, and still when \`matchMedia("(prefers-reduced-motion: reduce)").matches\`.
- **What the page can hold.** The same page can hold inline SVG, CSS gradients, a \`<canvas>\`, and fonts or images embedded as \`data:\` URLs; stack them over a gradient field. A scene is layers: a sky or field, a horizon or texture, a few shapes. Pick one idea and draw it with care. Resize a \`<canvas>\` only when the window size changes, never on every frame.
- **Make it read at a glance.** A person who asks for "deep sea" or "sunset" must see it in the first second, so build what they would name: for a deep sea a depth gradient from bright surface water to near-black, shafts of light and drifting particles; for a sunset a sun, a horizon, water or hills, warm light across the sky; for "calm blue" a rich blue field with soft moving light. Pick strong, visible values: saturated colours with a clear light-to-dark spread (at least three steps), light shafts or glows at 40 to 90% opacity, particles 1 to 4 px and bright. A glow at 5% opacity is invisible. The app puts a translucent layer over the scene (next point), which dulls it, so make the scene clearly more vivid and brighter than the look you want in the end, and put the loudest parts where the chat has no text. Calm motion only: slow drift, and no motion at all when \`prefers-reduced-motion\` is set.
- **Keep regions readable.** The background shows through the chat page only as much as \`--app-bg\` lets it: a translucent colour tinted like the scene, \`rgba(3, 20, 38, 0.5)\` for a deep sea. The self-check judges a see-through surface against white, so keep it at 50% opacity or more (below about 45% the chat's code chips fail 4.5:1); if you need more of the scene to show, lighten the scene, not the veil. Keep the sidebar, panel and composer (\`--app-sidebar-bg\`, \`--app-panel-bg\`, \`--app-composer-bg\`) at 96% opacity or more. The contrast, scale, accent and spacing rules above still apply in full.
- **Pair the scene with the type.** Choose a heading and a body face that fit the idea (embedded as \`data:\` fonts), set them with \`--app-font\`, and keep sizes on the app's scale.
- **Look, then critique.** Call \`look\` on the chat and the sidebar. Compare with the request: is it recognisable at a glance, with a clear depth or light gradient, visible light and particles, and enough contrast and movement? If the picture is a near-flat colour or a faint glow, raise the colours, opacity and contrast until it is not; fix anything that reads as a flat recolour or as noise.

One complete example, folder \`${SHADER_EXAMPLE_ID}/\`:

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
