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
