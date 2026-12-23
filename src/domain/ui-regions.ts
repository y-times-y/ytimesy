/**
 * The app's stable customization hooks: the regions a user style or a theme
 * may target with `[data-slot="..."]`, and the CSS variables it may set. The
 * UI changes daily; these names do not. A refactor that drops one fails
 * `ui-regions.test.ts`, and a rename needs a new API version of mods
 * (mod-manifest.ts).
 */
export const UI_REGIONS = {
	sidebar: "The left sidebar",
	"sidebar-lists": "The sidebar's Super agents and threads, together",
	"thread-list": "The list of threads in the sidebar",
	"thread-row": "One thread in the sidebar",
	"super-agent-row": "A Super agent row in the sidebar",
	composer: "The message box and its controls",
	messages: "The scrolling list of a chat's messages",
	message: "One message (data-role is user or assistant)",
	"right-panel": "The right panel",
	"right-panel-tabs": "The right panel's tab strip",
	"right-panel-tab": "One tab of the right panel",
	header: "The open chat's title row",
	settings: "The Settings window",
} as const;
export type UiRegion = keyof typeof UI_REGIONS;

/**
 * Every Super agent row and thread row says which project it belongs to:
 * `data-project-id`, and `--project-order`, one number for each project from
 * 1. This style needs no project's name, so it holds for new ones too.
 */
export const GROUP_BY_PROJECT_CSS = `/* One column of rows: each project's Super agent, then its threads. */
[data-slot="sidebar-lists"] { display: flex; flex-direction: column; }
[data-slot="sidebar-lists"] :has([data-slot="super-agent-row"], [data-slot="thread-row"]) { display: contents; }
[data-slot="sidebar-lists"] :is([data-slot="super-agent-row"], [data-slot="thread-row"]) { flex: none; }
[data-slot="super-agent-row"] { order: calc(var(--project-order) * 2); margin-top: 8px; }
/* Threads sit under it, joined by a thin line. */
[data-slot="thread-row"] { order: calc(var(--project-order) * 2 + 1); box-sizing: border-box; margin: 0 0 0 17px; width: calc(100% - 17px); padding-left: 5px; border-left: 1px solid var(--app-border); border-radius: 0 8px 8px 0; }
/* Status headings would split a project; older threads open at the end. */
[data-slot="sidebar-lists"] h4 { display: none; }
[data-slot="sidebar-lists"] :is([data-control="settled-toggle"], :has(> [data-control="settled-toggle"])) { order: 9999; }`;

/**
 * Single controls inside the regions, marked `data-control="..."`. Pinned
 * like the regions. Where controls share a row (the composer's toolbar, a
 * thread row), CSS `order` moves them (controls.css).
 */
export const UI_CONTROLS = {
	"composer-box": "The message box itself (text, files and toolbar)",
	"composer-input": "The text area you type in",
	"composer-toolbar": "The row of controls under the text area",
	"composer-controls":
		"The left group of that row (attach, mod buttons, model)",
	"model-controls": "The model picker with its status and context items",
	"model-picker": "The model picker button",
	attach: "The attach files button",
	send: "The Send button",
	stop: "The Stop button",
	"place-toggle": "Where the chat runs: this computer or the cloud",
	"thread-icon": "A thread row's icon",
	"thread-title": "A thread row's title (also in Super agent rows)",
	"thread-meta": "A thread row's second line: project, id and badges",
	"thread-badge": "One badge on a thread row (data-meta says which)",
	"thread-actions": "A thread row's buttons and status at the right",
	"settled-toggle": "The buttons that show older threads (Settled, Show more)",
	"header-title": "The open chat's title, id and branch",
	"header-thread-id": "The open chat's thread id",
	"right-panel-toggle": "The button that opens or closes the right panel",
	"right-panel-expand": "The button that widens the right panel",
	"right-panel-overview": "The right panel's Overview tab",
	"right-panel-new-tab": "The right panel's + button",
} as const;
export type UiControl = keyof typeof UI_CONTROLS;

/**
 * The public CSS variables, with what each changes. Unset, each keeps the
 * built-in look. The code and terminal colours are read by script when a
 * code block or terminal is drawn (code-theme-vars.ts, terminal-options.ts).
 */
export const UI_TOKENS = {
	"--app-bg": "Page background",
	"--app-text": "Main text colour",
	"--app-text-muted": "Secondary text colour",
	"--app-accent": "Accent colour (links, focus, highlights)",
	"--app-surface": "Raised surfaces such as cards",
	"--app-border": "Borders and dividers",
	"--app-sidebar-bg": "Sidebar background",
	"--app-panel-bg": "Right panel background",
	"--app-composer-bg": "Message box background",
	"--app-font": "Interface font family",
	"--app-font-mono": "Code font family",
	"--app-font-size": "List and menu text size",
	"--app-row-height": "Height of sidebar and list rows",
	"--app-gap": "Space between an icon and its label in rows",
	"--app-radius": "Corner radius of rows",
	"--app-canvas":
		"Base background colour: with --app-ink, sets every neutral (backgrounds, surfaces, borders, muted text) at once",
	"--app-ink": "Base text colour, the other end of the neutral palette",
	"--app-radius-lg": "Corner radius of menus, popovers and cards",
	"--app-shadow": "Shadow of menus and popovers",
	"--app-mark-1":
		"Logo Y, facet 1 (the main body). Set all five facets together so the mark keeps its shading",
	"--app-mark-2": "Logo Y, facet 2",
	"--app-mark-3": "Logo Y, facet 3",
	"--app-mark-4": "Logo Y, facet 4",
	"--app-mark-5": "Logo Y, facet 5 (the highlight)",
	"--app-mark-ink": 'The word "times" between the Ys, and the Y² outline',
	"--app-code-bg": "Code block background",
	"--app-code-text": "Plain code text and punctuation",
	"--app-code-comment": "Code comments",
	"--app-code-keyword": "Code keywords and tags",
	"--app-code-string": "Code strings",
	"--app-code-number": "Code numbers and constants",
	"--app-code-function": "Code function and class names",
	"--app-code-type": "Code types and built-ins",
	"--app-code-variable": "Code parameters and properties",
	"--app-terminal-bg": "Terminal background",
	"--app-terminal-text": "Terminal text and cursor",
	"--app-ansi-0": "Terminal colour 0 (black)",
	"--app-ansi-1": "Terminal colour 1 (red)",
	"--app-ansi-2": "Terminal colour 2 (green)",
	"--app-ansi-3": "Terminal colour 3 (yellow)",
	"--app-ansi-4": "Terminal colour 4 (blue)",
	"--app-ansi-5": "Terminal colour 5 (magenta)",
	"--app-ansi-6": "Terminal colour 6 (cyan)",
	"--app-ansi-7": "Terminal colour 7 (white)",
	"--app-ansi-8": "Terminal colour 8 (bright black)",
	"--app-ansi-9": "Terminal colour 9 (bright red)",
	"--app-ansi-10": "Terminal colour 10 (bright green)",
	"--app-ansi-11": "Terminal colour 11 (bright yellow)",
	"--app-ansi-12": "Terminal colour 12 (bright blue)",
	"--app-ansi-13": "Terminal colour 13 (bright magenta)",
	"--app-ansi-14": "Terminal colour 14 (bright cyan)",
	"--app-ansi-15": "Terminal colour 15 (bright white)",
} as const;
export type UiToken = keyof typeof UI_TOKENS;
