import { MOD_SHADERS_PATH } from "./mod-builtins";

/**
 * The guide's example of a shader scene (mods-guide.ts): a deep sea, with a
 * clear depth gradient from bright surface water to the dark below, shafts of
 * light, and drifting marine snow, over a theme that keeps the sidebar, panel
 * and composer solid enough to read. Still when the person asks for reduced
 * motion. Also what the journeys install.
 */
export const SHADER_EXAMPLE_ID = "deep-sea";

export const SHADER_EXAMPLE_FILES: Readonly<Record<string, string>> = {
	"mod.json": `${JSON.stringify(
		{
			id: SHADER_EXAMPLE_ID,
			name: "Deep sea",
			version: "1.0.0",
			api: 2,
			description: "Light shafts and drifting particles in deep water.",
			slots: [
				{
					type: "background",
					id: "scene",
					title: "Deep sea",
					entry: "scene.html",
				},
				{
					type: "theme",
					id: "theme",
					title: "Deep sea",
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
	html, body { margin: 0; height: 100%; overflow: hidden; background: #041a2e; }
	#sea, #fx { position: fixed; inset: 0; width: 100%; height: 100%; }
	#sea { background: linear-gradient(180deg, #1aa6c8 0%, #0a5c9a 50%, #041a2e 100%); }
	#depth { position: fixed; inset: 0; background: linear-gradient(180deg, rgba(0, 215, 225, 0.8) 0%, rgba(0, 120, 200, 0.35) 45%, rgba(0, 10, 50, 0.7) 100%); }
</style>
</head>
<body>
<div id="sea"></div>
<div id="depth"></div>
<canvas id="fx"></canvas>
<script src="${MOD_SHADERS_PATH}"></script>
<script>
	const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
	// After the first paint: the page shows its gradients at once and the shader joins when the GPU is ready.
	requestAnimationFrame(() => setTimeout(() => {
		ytimesyShaders.mount(document.getElementById("sea"), "meshGradient", {
			colors: ["#0a7fc0", "#00c2d4", "#0646a0", "#18e0c8"],
			speed: still ? 0 : 0.12,
			distortion: 0.9,
			swirl: 0.35,
		});
	}, 0));
	const canvas = document.getElementById("fx");
	const ctx = canvas.getContext("2d");
	const flakes = Array.from({ length: 90 }, () => ({ x: Math.random(), y: Math.random(), r: 1.2 + Math.random() * 3, v: 0.004 + Math.random() * 0.01 }));
	function draw(t) {
		const w = (canvas.width = innerWidth), h = (canvas.height = innerHeight);
		ctx.clearRect(0, 0, w, h);
		ctx.globalCompositeOperation = "screen";
		for (let i = 0; i < 6; i++) {
			const sway = Math.sin(t / 5000 + i * 1.7) * 0.04;
			const x0 = w * (0.1 + i * 0.17 + sway), spread = w * (0.06 + (i % 3) * 0.04);
			const g = ctx.createLinearGradient(x0, 0, x0 + w * 0.18, h * 0.85);
			g.addColorStop(0, "rgba(150, 255, 240, 0.95)");
			g.addColorStop(1, "rgba(190, 255, 245, 0)");
			ctx.fillStyle = g;
			ctx.beginPath();
			ctx.moveTo(x0 - spread, 0); ctx.lineTo(x0 + spread, 0);
			ctx.lineTo(x0 + w * 0.2 + spread * 2.4, h * 0.9); ctx.lineTo(x0 + w * 0.2 - spread * 2.4, h * 0.9);
			ctx.fill();
		}
		ctx.fillStyle = "rgba(240, 255, 252, 0.95)";
		for (const f of flakes) {
			const y = ((f.y - (still ? 0 : t * f.v / 1000)) % 1 + 1) % 1;
			ctx.globalAlpha = 0.25 + 0.6 * (1 - y);
			ctx.beginPath(); ctx.arc(f.x * w, y * h, f.r, 0, 7); ctx.fill();
		}
		ctx.globalAlpha = 1;
	}
	if (still) draw(0);
	else (function loop(t) { draw(t); requestAnimationFrame(loop); })(0);
</script>
</body>
</html>
`,
	"theme.css": `:root {
	--app-canvas: #04182a;
	--app-ink: #f4fcfc;
	--app-accent: #5fe0d0;
	--app-bg: rgba(3, 20, 38, 0.5);
	--app-text-muted: #bfd6dc;
	--app-sidebar-bg: rgba(4, 22, 38, 0.96);
	--app-panel-bg: rgba(4, 22, 38, 0.96);
	--app-composer-bg: rgba(4, 22, 38, 0.97);
}
`,
};
