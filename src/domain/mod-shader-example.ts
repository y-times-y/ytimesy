import { MOD_SHADERS_PATH } from "./mod-builtins";

/**
 * The guide's example of a shader background (mods-guide.ts): a slow,
 * dark mesh gradient behind the app, with a theme that keeps the sidebar,
 * panel and composer solid enough to read. Also what the journeys install.
 */
export const SHADER_EXAMPLE_ID = "aurora-desk";

export const SHADER_EXAMPLE_FILES: Readonly<Record<string, string>> = {
	"mod.json": `${JSON.stringify(
		{
			id: SHADER_EXAMPLE_ID,
			name: "Aurora desk",
			version: "1.0.0",
			api: 2,
			description: "A slow gradient behind the app.",
			slots: [
				{
					type: "background",
					id: "scene",
					title: "Aurora",
					entry: "scene.html",
				},
				{
					type: "theme",
					id: "theme",
					title: "Aurora",
					entry: "theme.css",
				},
			],
		},
		null,
		2,
	)}\n`,
	"scene.html": `<!doctype html>
<html>
<head>
<style>
	html, body { margin: 0; height: 100%; overflow: hidden; background: #0b1220; }
	#scene { position: fixed; inset: 0; }
</style>
</head>
<body>
<div id="scene"></div>
<script src="${MOD_SHADERS_PATH}"></script>
<script>
	const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
	ytimesyShaders.mount(document.getElementById("scene"), "meshGradient", {
		colors: ["#0b1220", "#16324a", "#1f4b5c", "#2a2250"],
		speed: still ? 0 : 0.15,
		distortion: 0.7,
		swirl: 0.2,
	});
</script>
</body>
</html>
`,
	"theme.css": `:root {
	--app-canvas: #0b1220;
	--app-ink: #e8eef5;
	--app-accent: #6cc4b8;
	--app-bg: rgba(11, 18, 32, 0.8);
	--app-text-muted: #c3ccd8;
	--app-sidebar-bg: rgba(11, 18, 32, 0.96);
	--app-panel-bg: rgba(11, 18, 32, 0.96);
	--app-composer-bg: rgba(11, 18, 32, 0.97);
}
`,
};
