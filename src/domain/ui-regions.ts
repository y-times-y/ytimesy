/**
 * The app's stable customization hooks: the regions a user style or a theme
 * may target with `[data-slot="..."]`, and the CSS variables it may set. The
 * UI changes daily; these names do not. A refactor that drops one fails
 * `ui-regions.test.ts`, and a rename needs a new API version of mods
 * (mod-manifest.ts).
 */
export const UI_REGIONS = {
	sidebar: "The left sidebar",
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
	"header-title": "The open chat's title, id and branch",
	"header-thread-id": "The open chat's thread id",
	"right-panel-toggle": "The button that opens or closes the right panel",
	"right-panel-expand": "The button that widens the right panel",
	"right-panel-overview": "The right panel's Overview tab",
	"right-panel-new-tab": "The right panel's + button",
} as const;
export type UiControl = keyof typeof UI_CONTROLS;

/** The public CSS variables, with what each changes. Unset, each keeps the built-in look. */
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
} as const;
export type UiToken = keyof typeof UI_TOKENS;
