// Renders the installer window's background (the brand's 1/0 rain, still, with
// an arrow from the app to Applications) to background.png and background@2x.png,
// Run from packages/desktop, once each, then join the two with macOS tiffutil:
//   ./node_modules/.bin/electron dmg/render-background.cjs
//   ./node_modules/.bin/electron dmg/render-background.cjs --2x
//   tiffutil -cathidpicheck dmg/background.png dmg/background@2x.png -out dmg/background.tiff
const { app, BrowserWindow } = require("electron");
const { writeFileSync } = require("node:fs");
const path = require("node:path");

const W = 660;
const H = 400;

function seeded(seed) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function columns() {
	const next = seeded(20261208);
	const tints = ["#D0D0CE", "#BCBCBA", "#A7A7A5"];
	const out = [];
	const count = 24;
	for (let c = 0; c < count; c++) {
		const left = ((c + 0.5) / count) * 100;
		const tint = tints[Math.floor(next() * 3)];
		const shift = Math.floor(next() * 40) - 40;
		let bits = "";
		for (let i = 0; i < 30; i++) bits += next() < 0.5 ? "0" : "1";
		const lit = Math.floor(next() * 30);
		const digits = [...bits]
			.map((b, i) =>
				i === lit
					? `<i style="color:#fff;text-shadow:0 0 6px #fff">${b}</i>`
					: `<i>${b}</i>`,
			)
			.join("");
		out.push(
			`<div class="col" style="left:${left}%;color:${tint};top:${shift}px">${digits}</div>`,
		);
	}
	return out.join("");
}

const html = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:#F2F2F0}
.col{position:absolute;width:14px;margin-left:-7px;font:600 15px/18px ui-monospace,Menlo,monospace;text-align:center;opacity:.55}
.col i{display:block;font-style:normal}
.fade{position:absolute;inset:0;background:radial-gradient(ellipse at 50% 48%,rgba(242,242,240,.96) 0,rgba(242,242,240,.9) 34%,rgba(242,242,240,.35) 100%)}
.arrow{position:absolute;left:285px;top:176px;width:90px;height:30px}
.hint{position:absolute;left:0;right:0;top:318px;text-align:center;font:500 13px -apple-system,system-ui,sans-serif;color:#6b6b69}
</style>
${columns()}
<div class="fade"></div>
<svg class="arrow" viewBox="0 0 90 30" fill="none" stroke="#8d8d8b" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15h74M66 3l14 12-14 12"/></svg>
<div class="hint">Drag ytimesy to Applications</div>`;

const scale = process.argv.includes("--2x") ? 2 : 1;
app.commandLine.appendSwitch("force-device-scale-factor", String(scale));

app.whenReady().then(async () => {
	const win = new BrowserWindow({
		width: W,
		height: H,
		show: false,
		useContentSize: true,
		frame: false,
	});
	await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
	await new Promise((r) => setTimeout(r, 400));
	const img = await win.webContents.capturePage();
	const sized = img.resize({ width: W * scale, height: H * scale });
	writeFileSync(
		path.join(__dirname, scale === 2 ? "background@2x.png" : "background.png"),
		sized.toPNG(),
	);
	app.quit();
});
