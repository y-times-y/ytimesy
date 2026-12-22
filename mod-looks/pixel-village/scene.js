"use strict";
// Lantern Village: every pixel here is drawn by this file.
// The world is WW art-pixels wide and centred; the ground is anchored to the bottom, the sky fills the rest.
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const cv = document.getElementById("c"), g = cv.getContext("2d");
const WW = 960, FPS = 14;
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
let S = 3, W = 0, H = 0, OX = 0, back, land, front, clouds = [], stars = [];
let working = false, cheerUntil = 0, meteor = null;

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function layer(w, h) { const c = document.createElement("canvas"); c.width = Math.max(1, w); c.height = Math.max(1, h); return [c, c.getContext("2d")]; }
function R(x, a, b, w, h, c) { x.fillStyle = c; x.fillRect(Math.round(a), Math.round(b), Math.round(w), Math.round(h)); }
const bay = (x, y) => (BAYER[(y & 3) * 4 + (x & 3)] + 0.5) / 16;

// ---------- sprites ----------
const PAL = { k: "#0b1020", s: "#e8b684", S: "#b97a58", w: "#efe4c8", W: "#b9a888", n: "#6b4230", N: "#432a26", y: "#ffcb5c", o: "#d97f38" };
const HEAD = ["..hhhhh...", ".hhhhhhh..", ".hhhsssh..", ".hhsskss..", ".hhsssss..", "..hssss..."];
const HATS = {
	hair: HEAD,
	straw: ["...yyyy...", "..yyyyyy..", "yyyyyyyyyy", ".hhsskss..", ".hhsssss..", "..hssss..."],
	hood: ["..cccc....", ".cccccc...", ".cccssss..", ".ccsskss..", ".ccsssss..", ".cccsss..."],
	scarf: ["..rrrrr...", ".rrrrrrr..", ".rrrsssr..", ".rrsskss..", ".rrsssss..", "..rrsss..."],
};
const BODY = ["..cccccc..", ".ccccccC..", ".cscccCs..", ".cscccCs..", "..bbbbb...", "..cccCC..."];
const LEGS = [["..pp.pp...", "..nn.nn..."], [".pp...pp..", ".nn....nn."], ["...ppp....", "...nnn...."], ["..pp..pp..", ".nn...nn.."]];
const SKIRT = [["..cccCCC..", "..nn.nn..."], [".ccccCCC..", ".nn...nn.."], ["..cccCCC..", "...nnn...."], [".ccccCCC..", "..nn..nn.."]];
function sprite(rows, pal, flip) {
	const w = rows[0].length, h = rows.length, [c, x] = layer(w + 2, h + 2);
	const at = (i, j) => rows[j] && rows[j][flip ? w - 1 - i : i] && rows[j][flip ? w - 1 - i : i] !== ".";
	for (let j = -1; j <= h; j++) for (let i = -1; i <= w; i++) {
		if (at(i, j)) R(x, i + 1, j + 1, 1, 1, pal[rows[j][flip ? w - 1 - i : i]] || PAL.k);
		else if (at(i - 1, j) || at(i + 1, j) || at(i, j - 1) || at(i, j + 1)) R(x, i + 1, j + 1, 1, 1, PAL.k);
	}
	return c;
}
function person(hat, h, c, C, p, skirt) {
	const pal = Object.assign({}, PAL, { h, c, C, p, r: c, b: "#4a3028" });
	return [false, true].map((f) => (skirt ? SKIRT : LEGS).map((l) => sprite(HATS[hat].concat(BODY, l), pal, f)));
}
const FOLK = [
	{ s: person("straw", "#8a5230", "#4f8fc0", "#33608c", "#5a4a68"), x: 250, lane: 0, v: 7, lamp: 0 },
	{ s: person("scarf", "#5a3428", "#c8584a", "#8c3440", "#4a3850", true), x: 345, lane: 1, v: 5, lamp: 0 },
	{ s: person("hood", "#3a2c40", "#55935c", "#356848", "#4a4038"), x: 545, lane: 1, v: 8, lamp: 1 },
	{ s: person("hair", "#d8a048", "#a874b8", "#744a88", "#504068", true), x: 640, lane: 0, v: 6, lamp: 0 },
	{ s: person("hair", "#c8ccd8", "#8892ac", "#59627e", "#3c4258"), x: 745, lane: 1, v: 4, lamp: 1 },
	{ s: person("hair", "#7a3a28", "#dca042", "#a06a2c", "#485878"), x: 450, lane: 0, v: 9, lamp: 0 },
].map((f, i) => Object.assign(f, { dir: i % 2 ? 1 : -1, home: f.x, wait: 0, step: i, hop: 0 }));
const CAT = [false, true].map((f) => [
	sprite(["n......n.n", ".n.....nnn", ".n.....nyn", "..nnnnnnnn", "..nnnnnnn.", "..n.n.n.n."], PAL, f),
	sprite([".......n.n", "nn.....nnn", "..n....nyn", "..nnnnnnnn", "..nnnnnnn.", "...nn.nn.."], PAL, f)]);
const cat = { x: 480, dir: 1, wait: 0 };
const DUCK = sprite(["....gg..", "....gkoo", "w..ww...", "wwwwww..", ".wwww..."], Object.assign({}, PAL, { g: "#3f8f68" }), false);

// ---------- buildings: x is the left wall in world pixels, b is the base, up from the bottom ----------
const ROOFS = { red: ["#b5523f", "#8c3a38", "#5f2834", "#d9775a"], teal: ["#3f7f8c", "#2c5f74", "#1e4258", "#68a8a8"], straw: ["#b98d48", "#8f6638", "#624430", "#dcb868"], plum: ["#7a5590", "#593f74", "#3c2c54", "#a07cb4"] };
const HOUSES = [
	{ x: 142, w: 40, h: 21, r: 19, roof: "teal", b: 100, door: 26, win: [7, 15] },
	{ x: 214, w: 34, h: 19, r: 17, roof: "straw", b: 103, door: 6, win: [17, 25] },
	{ x: 312, w: 46, h: 30, r: 21, roof: "red", b: 99, door: 20, win: [6, 33], up: [6, 19, 33], sign: 1 },
	{ x: 404, w: 32, h: 18, r: 16, roof: "plum", b: 106, door: 20, win: [6, 13] },
	{ x: 476, w: 42, h: 21, r: 19, roof: "straw", b: 100, door: 8, win: [21, 30] },
	{ x: 566, w: 36, h: 20, r: 18, roof: "red", b: 104, door: 23, win: [6, 14] },
	{ x: 634, w: 40, h: 28, r: 19, roof: "teal", b: 100, door: 17, win: [5, 29], up: [5, 17, 29] },
	{ x: 756, w: 36, h: 19, r: 18, roof: "plum", b: 102, door: 6, win: [18, 26] },
	{ x: 826, w: 40, h: 20, r: 18, roof: "red", b: 100, door: 25, win: [6, 14] },
];
const LAMPS = [196, 292, 374, 458, 534, 622, 690, 808];
const MILL = { x: 691, b: 108 };
const TOWER = { x: 274, b: 112 };
const BRIDGE = 588;
const glows = [];
function litWindow(x, a, b, t) {
	R(x, a - 1, b - 1, 7, 8, "#33222c"); R(x, a, b, 5, 6, "#ffc45a"); R(x, a, b, 5, 2, "#ffe49a"); R(x, a + 2, b, 1, 6, "#8a5230"); R(x, a, b + 3, 5, 1, "#8a5230");
	R(x, a - 1, b + 7, 7, 1, "#8d7360");
	glows.push([a + 2, b + 3, 11, t]);
}
function house(x, d) {
	const [m, dk, sh, hi] = ROOFS[d.roof], X = d.x - OX, B = H - d.b, T = B - d.h, r = rng(d.x);
	R(x, X - 3, B, d.w + 6, 2, "#14302f");
	R(x, X - 1, T, d.w + 2, d.h + 1, "#1a1826"); R(x, X, T, d.w, d.h, "#bda88a"); R(x, X + d.w - 6, T, 6, d.h, "#94806e"); R(x, X, T, d.w, 3, "#75645e");
	for (let i = 0; i < d.w; i += 2) if (r() < 0.35) R(x, X + i, T + 5 + r() * (d.h - 9), 2, 1, "#a8937a");
	const beam = "#583a34"; R(x, X, T, 2, d.h, beam); R(x, X + d.w - 2, T, 2, d.h, beam); R(x, X, B - 4, d.w, 1, beam);
	R(x, X, B - 3, d.w, 3, "#606880"); for (let i = 1; i < d.w; i += 5) R(x, X + i, B - 3 + (i % 2), 3, 1, "#838ca4");
	if (d.up) { R(x, X, B - 17, d.w, 2, beam); d.up.forEach((q, i) => litWindow(x, X + q, B - 26, d.x + i)); }
	const D = X + d.door; R(x, D - 1, B - 13, 9, 13, "#2c1c24"); R(x, D, B - 12, 7, 12, "#7d4a30"); R(x, D + 3, B - 12, 1, 12, "#5c3428"); R(x, D + 5, B - 6, 1, 1, "#ffcb5c"); R(x, D - 1, B, 9, 2, "#7d859c");
	d.win.forEach((q, i) => litWindow(x, X + q, B - 13, d.x + 7 + i));
	// shingle rows, narrowing to the ridge
	const ov = 5, rows = d.r;
	for (let j = 0; j < rows; j++) {
		const ins = Math.floor((rows - 1 - j) * 0.55), a = X - ov + ins, w = d.w + ov * 2 - ins * 2, y = T - rows + 3 + j;
		R(x, a - 1, y, w + 2, 1, "#17121f"); R(x, a, y, w, 1, j % 4 === 3 ? dk : m);
		if (j % 4 !== 3) for (let i = (Math.floor(j / 4) % 2) * 3; i < w; i += 6) R(x, a + i, y, 1, 1, dk);
		if (j % 4 === 0) for (let i = 2 + (Math.floor(j / 4) % 2) * 3; i < w - 2; i += 6) if (r() < 0.6) R(x, a + i, y, 2, 1, hi);
		R(x, a, y, 2, 1, dk); R(x, a + w - 3, y, 3, 1, sh);
	}
	const top = T - rows + 2, ti = Math.floor((rows - 1) * 0.55); R(x, X - ov + ti - 1, top, d.w + ov * 2 - ti * 2 + 2, 2, "#17121f"); R(x, X - ov + ti, top, d.w + ov * 2 - ti * 2, 1, hi);
	R(x, X - ov, T + 3, d.w + ov * 2, 1, "#17121f");
	d.cx = d.x + (d.w > 38 ? d.w - 12 : 8); d.cy = d.b + d.h + d.r + 3;
	R(x, d.cx - OX - 1, H - d.cy - 1, 8, 12, "#17121f"); R(x, d.cx - OX, H - d.cy, 6, 10, "#7b6a72"); R(x, d.cx - OX + 4, H - d.cy, 2, 10, "#574a5a"); R(x, d.cx - OX, H - d.cy, 6, 2, "#9c8b8c");
	if (d.sign) { R(x, X + d.w, B - 15, 9, 1, "#432a26"); R(x, X + d.w + 2, B - 14, 7, 8, "#2c1c24"); R(x, X + d.w + 3, B - 13, 5, 6, "#c89048"); R(x, X + d.w + 4, B - 12, 3, 3, "#fff0c0"); R(x, X + d.w + 5, B - 9, 1, 1, "#7a4a30"); }
}
function mill(x) {
	const X = MILL.x - OX, B = H - MILL.b;
	for (let j = 0; j < 44; j++) { const w = 18 + Math.floor(j * 0.27), a = X - w / 2; R(x, a - 1, B - 44 + j, w + 2, 1, "#1a1826"); R(x, a, B - 44 + j, w, 1, j % 9 === 8 ? "#9a8a84" : "#c9bca4"); R(x, a + w - 7, B - 44 + j, 7, 1, "#9a8a84"); R(x, a + w - 2, B - 44 + j, 2, 1, "#6f6470"); }
	for (let j = 0; j < 11; j++) { const w = 4 + j * 2; R(x, X - w / 2 - 1, B - 55 + j, w + 2, 1, "#17121f"); R(x, X - w / 2, B - 55 + j, w, 1, j % 4 === 3 ? "#8c3a38" : "#b5523f"); }
	R(x, X - 4, B - 13, 9, 13, "#2c1c24"); R(x, X - 3, B - 12, 7, 12, "#7d4a30"); litWindow(x, X - 2, B - 28, 91);
}
function tower(x) {
	const X = TOWER.x - OX, B = H - TOWER.b;
	R(x, X - 9, B - 58, 18, 58, "#151a30"); R(x, X - 8, B - 58, 16, 58, "#69718e"); R(x, X + 2, B - 58, 6, 58, "#4b5272");
	const r = rng(5); for (let j = 0; j < 58; j += 4) for (let i = (j % 8 ? 0 : 3); i < 15; i += 6) if (r() < 0.7) R(x, X - 8 + i, B - 58 + j, 4, 1, i > 9 ? "#3a405c" : "#858eaa");
	R(x, X - 11, B - 66, 22, 9, "#151a30"); R(x, X - 10, B - 65, 20, 7, "#69718e"); R(x, X + 3, B - 65, 7, 7, "#4b5272");
	for (let j = 0; j < 24; j++) { const w = 1 + Math.floor(j * 0.95); R(x, X - w / 2 - 1, B - 90 + j, w + 2, 1, "#17121f"); R(x, X - w / 2, B - 90 + j, w, 1, j % 5 === 4 ? "#3c2c54" : "#7a5590"); R(x, X + w / 2 - w / 4, B - 90 + j, w / 4, 1, "#593f74"); }
	litWindow(x, X - 3, B - 36, 17); litWindow(x, X - 5, B - 19, 23);
	R(x, X - 4, B - 53, 9, 11, "#2c1c24");
}
function pine(x, a, b, h, tone) {
	const c = tone ? ["#1d4a48", "#2f6a58", "#102c34"] : ["#17383f", "#22504c", "#0d222e"];
	R(x, a - 1, b - 3, 3, 4, "#33222c");
	for (let j = 0; j < h; j++) { const w = 1 + Math.floor((j % 6) * 0.9 + j * 0.32), y = b - 3 - h + j; R(x, a - w, y, w * 2 + 1, 1, c[2]); R(x, a - w + 1, y, w * 2 - 1, 1, c[0]); if (j % 6 > 2) R(x, a - w + 1, y, Math.max(1, w * 0.6), 1, c[1]); }
}
function oak(x, a, b, r0) {
	R(x, a - 2, b - 10, 5, 11, "#2c1c24"); R(x, a - 1, b - 10, 3, 10, "#6b4230");
	const bl = [[0, -18, r0], [-r0 * 0.7, -13, r0 * 0.7], [r0 * 0.7, -13, r0 * 0.7]];
	bl.forEach((q) => disc(x, a + q[0], b + q[1], q[2] + 1, "#0f2a30")); bl.forEach((q) => disc(x, a + q[0], b + q[1], q[2], "#1f5148"));
	bl.forEach((q) => disc(x, a + q[0] - 2, b + q[1] - 2, q[2] * 0.65, "#2f7058")); const r = rng(a * 7 + 3);
	for (let i = 0; i < 16; i++) R(x, a - r0 + r() * r0 * 1.7, b - 24 + r() * 13, 2, 1, r() < 0.5 ? "#4b9068" : "#1f5148");
}
function disc(x, a, b, r, c) { for (let j = -Math.floor(r); j <= r; j++) { const w = Math.floor(Math.sqrt(r * r - j * j)); R(x, Math.round(a) - w, Math.round(b) + j, w * 2 + 1, 1, c); } }

// ---------- static layers ----------
function build() {
	S = innerWidth < 700 ? 2 : Math.max(2, Math.round(Math.min(innerWidth / 440, innerHeight / 280)));
	W = Math.ceil(innerWidth / S); H = Math.ceil(innerHeight / S); OX = Math.floor((WW - W) / 2);
	cv.width = W; cv.height = H; cv.style.width = W * S + "px"; cv.style.height = H * S + "px";
	glows.length = 0;
	let x; const HZ = H - 128;
	// sky: dithered bands
	[back, x] = layer(W, H);
	const sky = [[9, 14, 42], [14, 24, 62], [22, 38, 86], [34, 58, 112], [54, 88, 134], [92, 124, 150], [150, 146, 148]];
	const im = x.createImageData(W, H);
	for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
		const p = Math.max(0, Math.min(1, j / HZ)), v = Math.pow(p, 1.25) * (sky.length - 1), c = sky[Math.min(sky.length - 1, Math.floor(v) + (v % 1 > bay(i, j) ? 1 : 0))], k = (j * W + i) * 4;
		im.data[k] = c[0]; im.data[k + 1] = c[1]; im.data[k + 2] = c[2]; im.data[k + 3] = 255;
	}
	x.putImageData(im, 0, 0);
	const r = rng(77); stars = [];
	for (let i = 0; i < W * HZ / 330; i++) stars.push({ x: Math.floor(r() * W), y: Math.floor(Math.pow(r(), 1.5) * HZ * 0.8), p: r() * 6.3, b: r() });
	// moon
	const mx = moonX(), my = moonY(); for (let j = -34; j <= 34; j++) for (let i = -34; i <= 34; i++) { const d = Math.hypot(i, j); if (d > 15 && d < 34 && (1 - (d - 15) / 19) * 0.55 > bay(mx + i, my + j)) R(x, mx + i, my + j, 1, 1, "rgba(190,215,235,.32)"); }
	disc(x, mx, my, 15, "#c9cfc4"); disc(x, mx - 1, my - 1, 14, "#f6efcf"); disc(x, mx - 3, my - 3, 9, "#fffbe6");
	[[4, -5, 3], [-6, 4, 2], [5, 6, 2], [-3, -7, 1]].forEach((q) => { disc(x, mx + q[0], my + q[1], q[2], "#d9d2b2"); });
	// two mountain ranges with moonlit faces
	[[46, 20, "#3f5f88", "#577ba0", "#2f4a72", 11, 0.021], [24, 13, "#2a4668", "#38597a", "#1e3454", 23, 0.034]].forEach((m) => {
		let prev = 0; for (let i = 0; i < W; i++) {
			const q = i + OX, saw = (n, f) => Math.abs(((q * f + n) % 2 + 2) % 2 - 1);
			const h = m[0] * (0.35 + 0.65 * saw(m[5] * 0.13, m[6])) + m[1] * saw(m[5] * 0.31, m[6] * 2.7) + 3 * saw(0.4, 0.31), y = Math.round(HZ + 6 - h);
			R(x, i, y, 1, H, m[2]); const up = h > prev; for (let j = 0; j < h; j++) if ((up ? 0.55 : 0.1) * (1 - j / h) + 0.06 > bay(i, y + j)) R(x, i, y + j, 1, 1, up ? m[3] : m[4]);
			if (m[0] > 40 && h > 46) R(x, i, y, 1, (h - 44) * 0.6 + (i % 3), "#c3d6e2"); prev = h;
		}
	});
	// far castle
	const kx = 543 - OX; disc(x, kx, HZ + 34, 44, "#203a54"); const K = (a, b, w, h) => { R(x, kx + a, HZ - b, w, h, "#182c48"); R(x, kx + a, HZ - b, 1, h, "#3c5c7c"); };
	K(-22, 21, 44, 14); K(-26, 32, 9, 26); K(17, 32, 9, 26); K(-6, 42, 12, 34); [-26, -22, 17, 21, -6, -1, 4].forEach((a, i) => R(x, kx + a, HZ - (i > 3 ? 44 : 34), 2, 2, "#182c48"));
	[[-23, 26], [20, 26], [-1, 35], [2, 27], [-12, 16], [10, 16]].forEach((q) => R(x, kx + q[0], HZ - q[1], 2, 3, "#ffc45a"));
	// forest line, grass
	const f = rng(31); for (let i = -4; i < WW; i += 5 + f() * 5) pine(x, Math.floor(i - OX), HZ + 10 + f() * 5, 15 + f() * 14, 0);

	[land, x] = layer(W, H); const GY = H - 118;
	R(x, 0, GY, W, 118, "#1f5148");
	const t = rng(9); for (let i = 0; i < WW * 1.6; i++) { const a = Math.floor(t() * WW) - OX, b = Math.floor(GY + t() * 118), q = t(); if (q < 0.5) R(x, a, b, 3, 1, "#19443f"); else if (q < 0.85) { R(x, a, b, 1, 2, "#347a5a"); R(x, a + 2, b - 1, 1, 2, "#347a5a"); } else R(x, a, b, 1, 1, ["#f0d890", "#c8dce8", "#d88898"][Math.floor(t() * 3)]); }
	for (let i = 0; i < W; i++) if ((i + OX) % 3) R(x, i, GY - 1, 1, 1, "#1f5148");
	// street
	const path = (a, b, w, h) => R(x, a, b, w, h, "#7a6656");
	const sy = H - 92; for (let i = 0; i < W; i++) { const q = i + OX, e = Math.round(Math.sin(q * 0.11) + Math.sin(q * 0.27)); R(x, i, sy + e - 1, 1, 20, "#123a38"); R(x, i, sy + e, 1, 18, "#75624f"); R(x, i, sy + e, 1, 1, "#92795f"); }
	for (let i = 0; i < WW; i++) { const a = Math.floor(t() * WW) - OX, b = sy + 3 + Math.floor(t() * 13); R(x, a, b, 3, 1, t() < 0.5 ? "#8f785f" : "#5f4f48"); }
	HOUSES.forEach((d) => path(d.x + d.door - OX, H - d.b, 7, d.b - 90));
	path(BRIDGE - 9 - OX, H - 78, 18, 10); path(BRIDGE - 9 - OX, H - 36, 18, 36);
	// river bed
	const ry = H - 67; for (let i = 0; i < W; i++) { const e = Math.round(Math.sin((i + OX) * 0.05) * 1.6); R(x, i, ry + e - 3, 1, 3, "#4e4a48"); R(x, i, ry + e - 3, 1, 1, "#7d7a68"); R(x, i, ry + e, 1, 30, "#1c477a"); R(x, i, ry + e, 1, 2, "#12305a"); R(x, i, ry + e + 9, 1, 14, "#22568a"); R(x, i, ry + e + 29, 1, 1, "#6aa0b8"); R(x, i, ry + e + 30, 1, 2, "#4e4a48"); }
	// things standing on the ground, back to front
	tower(x); mill(x);
	[[122, 104, 26], [200, 110, 30], [262, 101, 22], [386, 112, 30], [394, 107, 22], [448, 112, 28], [526, 108, 20], [556, 107, 18], [616, 111, 28], [742, 106, 26], [804, 110, 32], [880, 102, 30]].forEach((p) => pine(x, p[0] - OX, H - p[1], p[2], 1));
	HOUSES.forEach((d) => house(x, d));
	[[300, 98, 9], [552, 97, 10], [684, 97, 9]].forEach((p) => oak(x, p[0] - OX, H - p[1], p[2]));
	// well, market stall, barrels, fence
	const wx = 446 - OX, wy = H - 91; R(x, wx - 8, wy - 7, 16, 8, "#1a1826"); R(x, wx - 7, wy - 6, 14, 6, "#6d7690"); R(x, wx - 7, wy - 6, 14, 2, "#98a2b8"); R(x, wx - 5, wy - 5, 10, 1, "#12203c"); R(x, wx - 7, wy - 18, 1, 12, "#6b4230"); R(x, wx + 6, wy - 18, 1, 12, "#6b4230"); for (let j = 0; j < 6; j++) R(x, wx - 3 - j * 1.4, wy - 24 + j, 7 + j * 2.8, 1, j % 3 === 2 ? "#8c3a38" : "#b5523f");
	const sx = 520 - OX, by = H - 90; R(x, sx, by - 8, 26, 8, "#583a34"); R(x, sx, by - 9, 26, 2, "#a8784a"); for (let i = 0; i < 26; i++) R(x, sx + i, by - 23, 1, 7 + (i % 4 === 1 ? 1 : 0), i % 8 < 4 ? "#efe4c8" : "#c8584a"); R(x, sx, by - 16, 1, 8, "#6b4230"); R(x, sx + 25, by - 16, 1, 8, "#6b4230"); for (let i = 2; i < 24; i += 3) R(x, sx + i, by - 11, 2, 2, ["#d8703c", "#7cb050", "#dcb040"][(i / 3 | 0) % 3]);
	[188, 194, 366, 610, 678].forEach((q) => { R(x, q - OX, H - 100, 6, 8, "#1f1720"); R(x, q - OX + 1, H - 99, 4, 6, "#8a5a38"); R(x, q - OX + 1, H - 97, 4, 1, "#b8b0a0"); });
	for (let q = 100; q < WW; q += 6) if (Math.abs(q - BRIDGE) > 14) { R(x, q - OX, H - 75, 2, 5, "#7d5a40"); R(x, q - OX, H - 75, 2, 1, "#b08a60"); R(x, q - OX + 2, H - 73, 4, 1, "#64462f"); }
	LAMPS.forEach((q, i) => { const a = q - OX, b = H - 73; R(x, a - 1, b - 24, 3, 25, "#141424"); R(x, a, b - 23, 1, 23, "#515a74"); R(x, a - 3, b - 31, 7, 8, "#141424"); R(x, a - 2, b - 30, 5, 6, "#ffd67a"); R(x, a - 1, b - 29, 3, 3, "#fff6d0"); R(x, a - 2, b - 32, 5, 1, "#515a74"); glows.push([a, b - 27, 19, i * 3.1]); });

	[front, x] = layer(W, H);
	// stone bridge
	const bx = BRIDGE - OX; R(x, bx - 13, H - 73, 26, 42, "#1a1826"); R(x, bx - 12, H - 72, 24, 40, "#8c8790"); for (let j = 0; j < 40; j += 4) for (let i = j % 8 ? 0 : 3; i < 17; i += 6) R(x, bx - 9 + i, H - 72 + j, 4, 3, (i + j) % 5 ? "#a09a9c" : "#7a7684");
	[-13, 10].forEach((q) => { R(x, bx + q, H - 74, 4, 44, "#4a4c62"); R(x, bx + q, H - 74, 2, 44, "#b0b2be"); [74, 53, 32].forEach((k) => { R(x, bx + q - 1, H - k - 3, 6, 6, "#1a1826"); R(x, bx + q, H - k - 2, 4, 4, "#c4c6cc"); }); });
	// near bank: bushes, reeds
	const q = rng(55); for (let i = 0; i < WW; i += 7 + q() * 16) { const a = i - OX; if (Math.abs(i - BRIDGE) < 24) continue; if (q() < 0.55) for (let k = 0; k < 4; k++) { const h = 5 + q() * 7; R(x, a + k * 2, H - 34 - h, 1, h, "#2f7058"); if (k % 2) R(x, a + k * 2, H - 36 - h, 1, 3, "#8a5a38"); } else { const s = 5 + q() * 4, b = H - 22 + q() * 16; disc(x, a, b, s + 1, "#0f2a30"); disc(x, a, b, s, "#2a6552"); disc(x, a - 1, b - 2, s * 0.6, "#3f8a64"); for (let k = 0; k < 4; k++) R(x, a - s + q() * s * 2, b - s + q() * s, 1, 1, "#e8a0a8"); } }
	// clouds
	const c = rng(12); clouds = []; for (let i = 0; i < 9; i++) {
		const near = i % 2, w = near ? 70 + c() * 50 : 40 + c() * 34, h = near ? 24 : 15, [k, z] = layer(w, h), puffs = [];
		for (let n = 0; n < 9; n++) { const u = (n + 0.5) / 9, rr = (h * 0.42) * Math.sin(u * 3.1) * (0.65 + c() * 0.6) + 2; puffs.push([u * (w - 14) + 7, h - 3 - rr * 0.8, rr]); }
		const tones = near ? ["#4a6590", "#7d97b8", "#b4c6d4"] : ["#34507e", "#4f6d98", "#6f8cb0"];
		puffs.forEach((p) => disc(z, p[0], p[1], p[2], tones[0])); puffs.forEach((p) => disc(z, p[0], p[1] - 2, p[2] * 0.8, tones[1])); puffs.forEach((p) => disc(z, p[0] + 1, p[1] - p[2] * 0.45, p[2] * 0.45, tones[2])); z.clearRect(0, h - 3, w, 3);
		clouds.push({ k, x: (i / 9) * (W + 140) - 70 + c() * 20, y: (near ? 18 : 40) + c() * (HZ * 0.42), v: near ? 2.6 : 1.2, near });
	}
	clouds.sort((a, b) => a.near - b.near);
}
const moonX = () => Math.floor(W * 0.925), moonY = () => Math.min(48, Math.floor(H * 0.17));

// ---------- glow stamps: stepped rings, no smooth blur ----------
const stamps = {};
function glow(a, b, r, k) {
	if (!stamps[r]) { const [c, x] = layer(r * 2 + 1, r * 2 + 1); for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) { const d = 1 - Math.hypot(i, j) / r; if (d > 0 && d * 1.1 > bay(i + 40, j + 40) * 0.8) R(x, i + r, j + r, 1, 1, "rgba(255,170,70," + (0.1 + 0.26 * Math.ceil(d * 4) / 4).toFixed(2) + ")"); } stamps[r] = c; }
	g.globalAlpha = k; g.drawImage(stamps[r], Math.round(a - r), Math.round(b - r)); g.globalAlpha = 1;
}

// ---------- the living parts ----------
const smoke = [], sparks = [], flies = Array.from({ length: 26 }, (_, i) => ({ x: (i * 137) % WW, y: 12 + (i * 53) % 90, p: i }));
function moveFolk(dt, now) {
	FOLK.forEach((f, i) => {
		if (now < cheerUntil) { f.hop = Math.abs(Math.sin(now / 110 + i)) * 5; return; }
		f.hop = 0; if (f.wait > 0) { f.wait -= dt; return; }
		f.x += f.dir * f.v * dt; f.step += dt * f.v * 0.9;
		if (Math.abs(f.x - f.home) > 95) { f.dir = f.x > f.home ? -1 : 1; f.wait = 0.8; }
		if (Math.random() < dt * 0.07) { f.wait = 1.5 + Math.random() * 3; if (Math.random() < 0.4) f.dir *= -1; }
	});
	if (cat.wait > 0) cat.wait -= dt; else { cat.x += cat.dir * 13 * dt; if (cat.x < 180) cat.dir = 1; if (cat.x > 790) cat.dir = -1; if (Math.random() < dt * 0.15) { cat.wait = 2 + Math.random() * 4; if (Math.random() < 0.5) cat.dir *= -1; } }
}
function draw(now, dt) {
	const t = now / 1000, HZ = H - 128;
	g.drawImage(back, 0, 0);
	// stars blink in steps; none over the moon or the mountains
	for (const s of stars) { if (s.y > HZ - 60 || Math.hypot(s.x - moonX(), s.y - moonY()) < 24) continue; const k = Math.sin(t * (0.6 + s.b) + s.p); if (k < -0.55) continue; const big = s.b > 0.93; R(g, s.x, s.y, 1, 1, k > 0.6 || big ? "#fff6dc" : s.b > 0.5 ? "#9fb6dc" : "#6c86b8"); if (big && k > 0.2) { R(g, s.x - 1, s.y, 3, 1, "#c8d8f0"); R(g, s.x, s.y - 1, 1, 3, "#c8d8f0"); R(g, s.x, s.y, 1, 1, "#ffffff"); } }
	if (meteor) { meteor.x += 90 * dt; meteor.y += 34 * dt; meteor.l -= dt; for (let i = 0; i < 16; i++) R(g, meteor.x - i * 2, meteor.y - i * 0.75, 2, 1, i < 4 ? "#ffffff" : i < 9 ? "#b8d4f0" : "#5f80b4"); if (meteor.l < 0) meteor = null; }
	else if (Math.random() < dt * 0.05) meteor = { x: Math.random() * W * 0.7, y: 14 + Math.random() * 30, l: 1.1 };
	for (const c of clouds) { c.x += c.v * dt; if (c.x > W + 10) c.x = -c.k.width - 10; g.drawImage(c.k, Math.round(c.x), Math.round(c.y)); }
	g.drawImage(land, 0, 0);
	// windmill sails
	const mx = MILL.x - OX, my = H - MILL.b - 42, an = t * 0.55; for (let k = 0; k < 4; k++) { const a = an + k * Math.PI / 2, cx = Math.cos(a), sy = Math.sin(a); for (let i = 3; i < 29; i++) for (let j = 0; j < 7; j++) { if (i < 8 && j > 0) continue; const edge = j === 6 || i === 28 || i % 5 === 0; R(g, mx + cx * i - sy * j, my + sy * i + cx * j, 1, 1, j === 0 ? "#583a34" : edge ? "#a08c78" : "#efe4c8"); } } R(g, mx - 2, my - 2, 5, 5, "#2c1c24"); R(g, mx - 1, my - 1, 3, 3, "#c89048");
	// wizard tower: the window is violet at rest, and casts while the agent works
	const tx = TOWER.x - OX, ty = H - TOWER.b - 52, cast = working ? 0.5 + 0.5 * Math.sin(t * 7) : 0; R(g, tx - 3, ty, 7, 9, working ? (cast > 0.5 ? "#c8fff0" : "#5fe0c8") : "#a880d8"); R(g, tx, ty, 1, 9, "#33222c"); R(g, tx - 3, ty + 4, 7, 1, "#33222c");
	if (working && !still && Math.random() < dt * 14) sparks.push({ x: TOWER.x, y: H - ty - 4, vx: (Math.random() - 0.5) * 26, vy: 8 + Math.random() * 22, l: 1.6 });
	for (const d of glows) glow(d[0], d[1], d[2], 0.72 + 0.2 * Math.sin(t * 2.1 + d[3]) + (Math.sin(t * 13 + d[3] * 5) > 0.93 ? -0.25 : 0));
	// chimney smoke
	if (!still) HOUSES.forEach((d) => { if (Math.random() < dt * 1.1) smoke.push({ x: d.cx + 2, y: d.cy + 2, l: 4.2, p: Math.random() * 6 }); });
	for (let i = smoke.length - 1; i >= 0; i--) { const p = smoke[i]; p.l -= dt; p.y += 8 * dt; p.x += (2.4 + Math.sin(t + p.p)) * dt; if (p.l < 0) { smoke.splice(i, 1); continue; } const z = 1 + Math.floor((4.2 - p.l) * 1.1); g.globalAlpha = Math.min(0.55, Math.ceil(p.l * 2) / 12); R(g, p.x - OX - z / 2, H - p.y - z, z + 1, z, "#c4cede"); g.globalAlpha = 1; }
	for (let i = sparks.length - 1; i >= 0; i--) { const p = sparks[i]; p.l -= dt; p.x += p.vx * dt; p.y += p.vy * dt; if (p.l < 0) { sparks.splice(i, 1); continue; } R(g, p.x - OX, H - p.y, p.l > 0.8 ? 2 : 1, p.l > 0.8 ? 2 : 1, p.c || (p.l > 1 ? "#d8fff4" : "#5fe0c8")); }
	// river: running ripples, lamp and moon reflections
	const ry = H - 67; for (let j = 0; j < 9; j++) { const y = ry + 3 + j * 3, sp = 5 + (j % 3) * 3; for (let i = 0; i < 26; i++) { const a = ((i * 41 + j * 67 + t * sp) % (WW + 40)) - 20 - OX; if (a < -12 || a > W) continue; const l = 4 + ((i * 7 + j * 3) % 7); R(g, a, y, l, 1, (i + j) % 3 ? "#3b7cae" : "#78b4d0"); } }
	LAMPS.forEach((q, i) => { for (let j = 0; j < 7; j++) { const w = Math.sin(t * 3 + j * 1.7 + i) * 2; R(g, q - OX + w - 2 + (j % 2), ry + 3 + j * 3, 5 - (j >> 1), 1, j < 3 ? "#ffcf78" : "#c8924c"); } });
	for (let j = 0; j < 9; j++) { const w = Math.sin(t * 2.2 + j * 2.1) * 3; R(g, moonX() + w - 6 + (j % 3), ry + 2 + j * 3, 11 - (j % 4) * 2, 1, "#dfe8dc"); }
	// ducks and a lantern boat ride the current
	const dx = ((t * 3 + 430) % (WW + 60)) - 30; [0, 13, 23].forEach((o, i) => g.drawImage(DUCK, Math.round(dx - o - OX), Math.round(ry + 15 + (i % 2) * 3 + Math.sin(t * 2 + i) * 0.8)));
	const ox = Math.round(WW - ((t * 5 + 330) % (WW + 80)) + 40 - OX), oy = Math.round(ry + 7 + Math.sin(t * 1.4)); R(g, ox - 1, oy + 5, 28, 6, "#17121f"); R(g, ox, oy + 5, 26, 2, "#a8784a"); R(g, ox + 2, oy + 7, 22, 3, "#6b4230"); g.drawImage(FOLK[4].s[1][0], 0, 0, 12, 12, ox + 9, oy - 5, 12, 12); R(g, ox + 3, oy - 4, 1, 9, "#432a26"); R(g, ox + 1, oy - 5, 4, 4, "#ffd67a"); glow(ox + 3, oy - 3, 11, 0.8);
	g.drawImage(front, 0, 0);
	// villagers, the far lane first
	moveFolk(dt, now);
	[0, 1].forEach((lane) => FOLK.forEach((f) => {
		if (f.lane !== lane) return;
		const a = Math.round(f.x - OX), b = H - 93 + lane * 9 - Math.round(f.hop), cheerNow = now < cheerUntil;
		R(g, a + 2, H - 78 + lane * 9, 8, 1, "#4a3d3a"); g.drawImage(f.s[f.dir < 0 ? 1 : 0][f.wait > 0 || cheerNow ? 0 : Math.floor(f.step) % 4], a, b);
		if (f.lamp) { const q = a + (f.dir < 0 ? 0 : 10); R(g, q, b + 9, 3, 4, "#2c1c24"); R(g, q, b + 10, 3, 2, "#ffd67a"); glow(q + 1, b + 11, 11, 0.8); }
		if (cheerNow) { R(g, a + 3, b - 11, 7, 9, "#17121f"); R(g, a + 4, b - 10, 5, 7, "#fff6dc"); R(g, a + 6, b - 9, 1, 3, "#c8584a"); R(g, a + 6, b - 5, 1, 1, "#c8584a"); }
	}));
	g.drawImage(CAT[cat.dir < 0 ? 1 : 0][cat.wait > 0 ? 0 : Math.floor(t * 6) % 2], Math.round(cat.x - OX), H - 79);
	// fireflies
	for (const f of flies) { const k = Math.sin(t * 1.3 + f.p * 2.4); if (k < 0) continue; const a = f.x + Math.sin(t * 0.4 + f.p) * 14 - OX, b = H - f.y - Math.sin(t * 0.7 + f.p * 1.7) * 7; R(g, a, b, 1, 1, k > 0.6 ? "#f4ffb0" : "#a8c860"); if (k > 0.85) { g.globalAlpha = 0.35; R(g, a - 1, b, 3, 1, "#d8f080"); R(g, a, b - 1, 1, 3, "#d8f080"); g.globalAlpha = 1; } }
}
// a finished turn: fireworks, and the village cheers
function cheer() {
	if (still) return; cheerUntil = performance.now() + 2600;
	const cs = ["#ffcb5c", "#f08870", "#7fe0d0", "#fff6dc"];
	for (let b = 0; b < 4; b++) { const bx = OX + W * (0.16 + b * 0.24), by = 175 + (b % 2) * 24; for (let i = 0; i < 26; i++) { const a = i / 26 * 6.283, v = 14 + (i % 3) * 9; sparks.push({ x: bx, y: by, vx: Math.cos(a) * v, vy: Math.sin(a) * v, l: 1 + (i % 4) * 0.25, c: cs[(b + i % 2) % 4] }); } }
}
let last = 0, rs;
const roomy = () => innerWidth > 60 && innerHeight > 60;
function loop(now) {
	if (now - last >= 1000 / FPS - 2 && roomy()) { const dt = Math.min(0.12, (now - last) / 1000); last = now; draw(now, dt); }
	requestAnimationFrame(loop);
}
function startVillage() {
	build();
	draw(still ? 4000 : 0, 0); // a first picture at once, before the loop runs
	if (!still) requestAnimationFrame(loop);
	addEventListener("resize", () => { clearTimeout(rs); rs = setTimeout(() => { if (!roomy()) return; build(); if (still) draw(4000, 0); }, 120); });
	const on = (name, fn) => { try { Promise.resolve(window.ytimesy && ytimesy.on(name, fn)).catch(() => {}); } catch (e) { /* the village lives on without turn events */ } };
	on("turn.started", () => { working = true; });
	on("message.sent", () => { working = true; });
	on("turn.finished", () => { working = false; cheer(); });
}
