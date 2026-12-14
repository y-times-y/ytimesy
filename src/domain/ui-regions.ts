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
