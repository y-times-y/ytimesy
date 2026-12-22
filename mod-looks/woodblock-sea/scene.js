// An original woodblock sea, drawn as flat colour blocks plus an ink key block.
(() => {
	const INK = "#1a2438", FOAM = "#f8f1dd", PALE = "#a8c9c6", RED = "#c73e2a", PAPER = "#efe2c4";
	const TAU = Math.PI * 2;
	const reduced = matchMedia("(prefers-reduced-motion: reduce)");
	const canvas = document.getElementById("sea"), ctx = canvas.getContext("2d");
	const grain = document.getElementById("grain");
	const still = document.createElement("canvas"); // sky and mountain, printed once per size
	let W = 0, H = 0, U = 0, D = 1, T = 40, energy = 1, target = 1;

	const hash = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
	const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
	const lerp = (a, b, t) => a + (b - a) * t;
	// The scene is composed from the right edge, so the sun and the great wave stay in frame.
	const X = (f) => W - (1 - f) * U;

	/* ---------- the still blocks: sky, mountain, hills ---------- */
	function ridge(u) {
		const a = Math.abs(u);
		let v = Math.pow(1 - a, u < 0 ? 1.65 : 1.95);
		v += 0.035 * Math.exp(-Math.pow((u - 0.34) / 0.07, 2)) + 0.02 * Math.exp(-Math.pow((u + 0.42) / 0.08, 2));
		const top = 0.87 + 0.022 * Math.sin(u * 95) + (u > 0 ? 0.02 : -0.012);
		return Math.min(v, top);
	}
	function printStill() {
		still.width = canvas.width; still.height = canvas.height;
		const c = still.getContext("2d");
		c.setTransform(D, 0, 0, D, 0, 0);
		const hz = H * 0.66;
		const sky = c.createLinearGradient(0, 0, 0, hz);
		sky.addColorStop(0, "#2d5d84"); sky.addColorStop(0.1, "#5f8b9c"); sky.addColorStop(0.24, "#cbd3c0");
		sky.addColorStop(0.42, PAPER); sky.addColorStop(0.75, "#f0d9b4"); sky.addColorStop(1, "#e6ae86");
		c.fillStyle = sky; c.fillRect(0, 0, W, H);

		const cx = W * 0.325, half = Math.max(U * 0.34, 230), mh = H * 0.41, N = 260;
		const trace = () => {
			c.beginPath(); c.moveTo(cx - half, hz + 4);
			for (let i = 0; i <= N; i++) { const u = -1 + (2 * i) / N; c.lineTo(cx + u * half, hz - ridge(u) * mh); }
			c.lineTo(cx + half, hz + 4); c.closePath();
		};
		c.save();
		trace();
		const body = c.createLinearGradient(0, hz - mh, 0, hz);
		body.addColorStop(0, "#27486b"); body.addColorStop(0.45, "#4b7387"); body.addColorStop(0.8, "#a9b7a6"); body.addColorStop(1, "#e9cfa6");
		c.fillStyle = body; c.fill(); c.clip();
		// gullies cut down the slopes
		c.lineCap = "round";
		for (let i = 0; i < 46; i++) {
			const s = (i / 45) * 2 - 1, x0 = cx + s * half * 0.13, y0 = hz - mh * 0.86;
			const len = 0.45 + hash(i) * 0.5;
			c.strokeStyle = i % 3 ? "rgba(26,36,56,.42)" : "rgba(248,241,221,.3)";
			c.lineWidth = 0.8 + hash(i + 9) * 1.3;
			c.beginPath(); c.moveTo(x0, y0);
			c.quadraticCurveTo(cx + s * half * 0.24, hz - mh * 0.42, cx + s * half * (0.3 + len * 0.62), hz - mh * 0.42 + mh * 0.42 * len);
			c.stroke();
		}
		// snow, with long uneven tongues
		c.beginPath(); c.moveTo(cx - half * 0.4, hz - mh * 1.2);
		const teeth = 19;
		for (let i = 0; i <= teeth; i++) {
			const s = (i / teeth) * 2 - 1;
			const low = i % 2 ? 0.36 + hash(i * 3) * 0.13 : 0.6 + hash(i * 5) * 0.08;
			c.lineTo(cx + s * half * 0.4, hz - mh * low);
		}
		c.lineTo(cx + half * 0.4, hz - mh * 1.2); c.closePath();
		c.fillStyle = FOAM; c.fill(); c.strokeStyle = INK; c.lineWidth = 1.1; c.lineJoin = "round"; c.stroke();
		for (let i = 0; i < 13; i++) {
			const s = (i / 12) * 2 - 1;
			c.strokeStyle = "rgba(45,93,132,.5)"; c.lineWidth = 1;
			c.beginPath(); c.moveTo(cx + s * half * 0.09, hz - mh * 0.84);
			c.lineTo(cx + s * half * (0.15 + hash(i) * 0.05), hz - mh * (0.62 + hash(i + 4) * 0.08)); c.stroke();
		}
		c.restore();
		// the key block sits a hair off register, as hand printing does
		c.save(); c.translate(1.4, -1); trace(); c.strokeStyle = INK; c.lineWidth = 1.8; c.lineJoin = "round"; c.stroke(); c.restore();

		// low hills with rows of cut marks
		for (let k = 0; k < 2; k++) {
			c.beginPath(); c.moveTo(-10, hz + 30);
			for (let x = -10; x <= W + 10; x += 6) {
				const e = 16 + 11 * Math.sin(x * 0.0083 + k * 2.4) + 6 * Math.sin(x * 0.027 + k);
				c.lineTo(x, hz - e * (k ? 0.62 : 1.15));
			}
			c.lineTo(W + 10, hz + 30); c.closePath();
			c.fillStyle = k ? "#5d7f6b" : "#8fa88c"; c.fill(); c.strokeStyle = INK; c.lineWidth = 1.2; c.stroke();
		}
	}

	function printGrain() {
		grain.width = canvas.width; grain.height = canvas.height;
		const g = grain.getContext("2d"), S = 256;
		const tile = document.createElement("canvas"); tile.width = tile.height = S;
		const t = tile.getContext("2d"), img = t.createImageData(S, S);
		for (let i = 0; i < S * S; i++) {
			const r = Math.random(), light = Math.random() > 0.45;
			img.data[i * 4] = light ? 255 : 45; img.data[i * 4 + 1] = light ? 246 : 34; img.data[i * 4 + 2] = light ? 222 : 24;
			img.data[i * 4 + 3] = r > 0.985 ? 80 : r * 23;
		}
		t.putImageData(img, 0, 0);
		g.fillStyle = g.createPattern(tile, "repeat"); g.fillRect(0, 0, grain.width, grain.height);
		g.setTransform(D, 0, 0, D, 0, 0);
		// the plank's own grain, bending round two knots
		const knots = [[W * 0.66, H * 0.2, 70], [W * 0.25, H * 0.82, 90]];
		for (let y = -20; y < H + 20; y += 6) {
			g.beginPath();
			for (let x = 0; x <= W + 16; x += 16) {
				let yy = y + 5 * Math.sin(x * 0.0035 + y * 0.013) + 2 * Math.sin(x * 0.011 + y * 0.05);
				for (const [kx, ky, kr] of knots) {
					const d = yy - ky; yy += (d >= 0 ? 1 : -1) * 22 * Math.exp(-(Math.pow((x - kx) / kr, 2) + Math.pow(d / 42, 2)));
				}
				x ? g.lineTo(x, yy) : g.moveTo(x, yy);
			}
			g.strokeStyle = hash(y) > 0.5 ? "rgba(60,38,20,.085)" : "rgba(255,246,222,.11)";
			g.lineWidth = 0.6 + hash(y + 2) * 1.2; g.stroke();
		}
		// paper fibres
		for (let i = 0; i < W / 9; i++) {
			const x = Math.random() * W, y = Math.random() * H, a = Math.random() * TAU, l = 6 + Math.random() * 16;
			g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + Math.cos(a) * l * 0.5 + 3, y + Math.sin(a) * l * 0.5 - 3, x + Math.cos(a) * l, y + Math.sin(a) * l);
			g.strokeStyle = Math.random() > 0.4 ? "rgba(255,248,228,.28)" : "rgba(90,62,34,.16)"; g.lineWidth = 0.7; g.stroke();
		}
	}

	/* ---------- foam: every lobe is a disc, inked then whitened ---------- */
	let discs = [];
	const disc = (x, y, r) => { if (r > 0.4) discs.push(x, y, r); };
	function claw(x, y, len, angle, curl, r) {
		const n = 7;
		for (let i = 0; i <= n; i++) {
			disc(x, y, r * (1 - (i / n) * 0.78));
			angle += curl / n; x += (Math.cos(angle) * len) / n; y += (Math.sin(angle) * len) / n;
		}
	}
	function printFoam(line) {
		const pass = (grow, dx, dy, colour) => {
			ctx.beginPath();
			for (let i = 0; i < discs.length; i += 3) {
				const r = discs[i + 2] * grow[0] + grow[1]; if (r <= 0) continue;
				ctx.moveTo(discs[i] + dx + r, discs[i + 1] + dy); ctx.arc(discs[i] + dx, discs[i + 1] + dy, r, 0, TAU);
			}
			ctx.fillStyle = colour; ctx.fill();
		};
		pass([1, line], 0, 0, INK);
		pass([1, 0], 0, 0, PALE);
		pass([0.86, 0], -0.6, -1.1, FOAM);
		// little cut arcs inside the bigger lobes
		ctx.beginPath();
		for (let i = 0; i < discs.length; i += 3) {
			const r = discs[i + 2]; if (r < 5 || (i / 3) % 2) continue;
			ctx.moveTo(discs[i] + r * 0.45, discs[i + 1]); ctx.arc(discs[i], discs[i + 1], r * 0.45, 0, 2.2);
		}
		ctx.strokeStyle = "#4f86a0"; ctx.lineWidth = 1; ctx.stroke();
		discs = [];
	}

	/* ---------- the rolling sea ---------- */
	const LAYERS = [
		{ y: 0.662, A: 4, L: 130, v: 0.55, c: ["#9dbdb4", "#7fa9aa"], b: 2, band: "#c9d8c4", foam: 0 },
		{ y: 0.692, A: 10, L: 230, v: 0.6, c: ["#6b9ea6", "#4d8599"], b: 3, band: "#a8c9c6", foam: 0 },
		{ y: 0.745, A: 21, L: 350, v: 0.62, c: ["#3f7a97", "#2b6187"], b: 4, band: "#8db8bf", foam: 0.8 },
		{ y: 0.842, A: 36, L: 500, v: 0.66, c: ["#25588a", "#1a4170"], b: 5, band: "#7fadba", foam: 1 },
		{ y: 0.945, A: 44, L: 640, v: 0.7, c: ["#1b4474", "#122c50"], b: 5, band: "#6c9db1", foam: 1 },
	];
	const out = [0, 0];
	function water(l, a, d) {
		const k = TAU / l.L, p = k * a + l.v * T, fade = Math.exp(-d / (l.L * 0.17));
		const A = l.A * l.s * energy * (0.82 + 0.24 * Math.sin(a * 0.0037 + T * 0.13 + l.y * 40)) * fade;
		const c = Math.cos(p), e = (c + 1) / 2;
		out[0] = a - 1.35 * A * Math.sin(p) - 0.75 * A * e * e * e;
		out[1] = l.y * H + d - A * c - A * 0.13 * Math.sin(k * 2.7 * a - T * 0.5);
		return out;
	}
	function printLayer(l) {
		const step = Math.max(6, l.L / 46), a0 = -l.L * 0.6, a1 = W + l.L * 0.6;
		const edge = (d) => { for (let a = a0; a <= a1; a += step) { water(l, a, d); ctx.lineTo(out[0], out[1]); } };
		ctx.beginPath(); ctx.moveTo(-200, H + 60); edge(0); ctx.lineTo(W + 200, H + 60); ctx.closePath();
		const g = ctx.createLinearGradient(0, l.y * H - l.A * l.s, 0, l.y * H + l.L * 0.32);
		g.addColorStop(0, l.c[0]); g.addColorStop(1, l.c[1]); ctx.fillStyle = g; ctx.fill();
		// carved bands: each one swells under a crest and thins to a hair in the trough
		const k = TAU / l.L; ctx.fillStyle = l.band;
		for (let i = 0; i < l.b; i++) {
			const d = l.L * (0.034 + i * 0.05 + i * i * 0.004), th = l.L * 0.017;
			ctx.beginPath();
			for (let a = a0; a <= a1; a += step) { water(l, a, d); ctx.lineTo(out[0], out[1]); }
			for (let a = a1; a >= a0; a -= step) {
				const e = (Math.cos(k * a + l.v * T - 0.5) + 1) / 2;
				water(l, a, d + th * (0.12 + e * (0.9 - i * 0.12))); ctx.lineTo(out[0], out[1]);
			}
			ctx.closePath(); ctx.fill();
		}
		ctx.beginPath(); edge(0); ctx.strokeStyle = INK; ctx.lineWidth = l.foam ? 2 : 1.2; ctx.lineJoin = "round"; ctx.stroke();
		if (!l.foam) return;

		const A = l.A * l.s * energy * l.foam;
		const first = Math.floor((k * a0 + l.v * T) / TAU), last = Math.ceil((k * a1 + l.v * T) / TAU);
		for (let n = first; n <= last; n++) {
			const at = (p, d) => water(l, (n * TAU + p - l.v * T) / k, d);
			const seed = n * 31 + l.L, size = 0.75 + hash(seed) * 0.45;
			for (let i = 0; i <= 17; i++) {
				const s = i / 17, p = -0.95 + s * 1.9, swell = Math.sin(Math.PI * clamp(s * 0.94 + 0.04, 0, 1));
				const r = A * size * (0.07 + 0.17 * swell) * (0.75 + 0.5 * hash(seed + i)) * (1 + 0.08 * Math.sin(T * 1.6 + i * 1.9));
				at(p, r * 0.3); disc(out[0], out[1], r);
				if (i % 2) { at(p, r * 1.7); disc(out[0], out[1], r * 0.6); }
			}
			for (let i = 0; i < 6; i++) {
				at(-0.98 + i * 0.17, A * 0.08);
				claw(out[0], out[1], A * size * (0.42 + 0.3 * hash(seed + i * 7)), 2.5 - i * 0.05 + 0.12 * Math.sin(T * 1.1 + i), -1.7, A * size * 0.105);
			}
			for (let i = 0; i < 7; i++) {
				const life = (T * 0.2 + hash(seed + i * 13)) % 1;
				at(-0.5, 0);
				disc(out[0] - A * (0.2 + life * (0.9 + hash(seed + i))), out[1] - A * (0.35 + Math.sin(life * Math.PI) * (0.2 + 0.5 * hash(seed + i * 3)) - life * 0.6), A * 0.05 * Math.sin(life * Math.PI));
			}
		}
		printFoam(1.7);
	}

	/* ---------- the great wave ---------- */
	const FACE = [[0.5, 0.97, 0], [0.68, 0.925, 0], [0.815, 0.82, 0.15], [0.875, 0.68, 0.4], [0.868, 0.565, 0.7], [0.825, 0.5, 0.9], [0.772, 0.535, 1.1]];
	const BACK = [[1.2, 0.84, 0], [1.09, 0.74, 0.05], [1.02, 0.61, 0.25], [0.965, 0.49, 0.5], [0.895, 0.418, 0.8], [0.815, 0.425, 1], [0.772, 0.535, 1.1]];
	function curve(points, n) {
		const p = points.map(([x, y, w]) => [X(x) - Math.sin(T * 0.42) * 0.014 * w * U, (y + (Math.sin(T * 0.42 + 0.9) * 0.018 - (energy - 1) * 0.12) * w) * H]);
		const res = [], m = p.length - 1;
		for (let i = 0; i <= n; i++) {
			const f = (i / n) * m, j = Math.min(m - 1, Math.floor(f)), t = f - j;
			const a = p[Math.max(0, j - 1)], b = p[j], c = p[j + 1], d = p[Math.min(m, j + 2)];
			const q = (z) => 0.5 * (2 * b[z] + (c[z] - a[z]) * t + (2 * a[z] - 5 * b[z] + 4 * c[z] - d[z]) * t * t + (3 * b[z] - a[z] - 3 * c[z] + d[z]) * t * t * t);
			res.push([q(0), q(1)]);
		}
		return res;
	}
	function printGreatWave() {
		const n = 54, face = curve(FACE, n), back = curve(BACK, n), h = H;
		const trace = () => { ctx.beginPath(); face.forEach((p) => ctx.lineTo(p[0], p[1])); for (let i = n; i >= 0; i--) ctx.lineTo(back[i][0], back[i][1]); ctx.lineTo(W + 300, H + 60); ctx.lineTo(face[0][0], H + 60); ctx.closePath(); };
		trace();
		const g = ctx.createLinearGradient(0, h * 0.42, 0, h * 0.9);
		g.addColorStop(0, "#1d4a7a"); g.addColorStop(1, "#2f6b92"); ctx.fillStyle = g; ctx.fill();
		// water is drawn up the face: bands travel from the hollow over to the back
		const N = 10, off = (T * 0.09) % 1;
		for (let i = -1; i < N; i++) {
			const s0 = clamp((i + off) / N, 0, 1), s1 = clamp((i + off + 0.46) / N, 0, 1);
			if (s1 <= s0) continue;
			const end = n - 3; ctx.beginPath();
			for (let j = 0; j <= end; j++) ctx.lineTo(lerp(face[j][0], back[j][0], s0), lerp(face[j][1], back[j][1], s0));
			for (let j = end; j >= 0; j--) {
				const s = lerp(s1, s0, 0.35 + 0.3 * Math.sin(j * 0.16 + i));
				ctx.lineTo(lerp(face[j][0], back[j][0], s), lerp(face[j][1], back[j][1], s));
			}
			ctx.closePath(); ctx.fillStyle = "#b9d3cb"; ctx.fill();
			ctx.strokeStyle = "rgba(26,36,56,.55)"; ctx.lineWidth = 0.9; ctx.stroke();
		}
		ctx.beginPath(); face.forEach((p) => ctx.lineTo(p[0], p[1])); for (let i = n; i >= 0; i--) ctx.lineTo(back[i][0], back[i][1]);
		ctx.strokeStyle = INK; ctx.lineWidth = 2.6; ctx.lineJoin = "round"; ctx.stroke();

		const u = Math.min(h, U * 0.75);
		for (let i = 0; i <= 30; i++) {
			const s = i / 30, j = Math.round(lerp(n * 0.42, n, s)), r = u * (0.006 + 0.017 * Math.sin(Math.PI * (0.12 + s * 0.8))) * (0.75 + 0.55 * hash(i + 3)) * (1 + 0.07 * Math.sin(T * 1.5 + i * 2.1));
			disc(back[j][0], back[j][1], r);
			const q = 0.1 + 0.12 * hash(i * 5);
			disc(lerp(back[j][0], face[j][0], q), lerp(back[j][1], face[j][1], q), r * 0.8);
		}
		for (let i = 0; i < 13; i++) {
			const s = i / 12, j = Math.round(lerp(n * 0.76, n, s));
			disc(face[j][0], face[j][1], u * 0.011 * (0.8 + 0.5 * hash(i)));
			const sway = 0.14 * Math.sin(T * 0.9 + i * 0.8);
			claw(face[j][0], face[j][1], u * (0.045 + 0.04 * hash(i * 11 + 2)), 2.35 + sway - s * 0.1, -1.9, u * 0.0105);
			if (i > 5) claw(lerp(back[j][0], face[j][0], 0.3), lerp(back[j][1], face[j][1], 0.3), u * (0.05 + 0.035 * hash(i * 17)), 3 + sway, -1.9, u * 0.0105);
		}
		const tip = face[n];
		for (let i = 0; i < 34; i++) {
			const life = (T * (0.1 + 0.06 * hash(i)) + hash(i * 7)) % 1, reach = 0.03 + 0.16 * hash(i * 3);
			disc(tip[0] + u * (0.07 - life * reach - 0.05 * hash(i * 9)), tip[1] - u * (0.1 * hash(i * 13) + 0.12 * Math.sin(life * 2.4) - 0.3 * life * life), u * 0.0052 * (0.5 + hash(i * 19)) * Math.sin(life * Math.PI) * 1.5);
		}
		printFoam(1.8);
	}

	/* ---------- boats ---------- */
	const BOATS = [
		{ layer: 1, at: 0.56, v: 3.2, s: 0.55, sail: true },
		{ layer: 2, at: 0.27, v: 4.6, s: 0.85, sail: true },
		{ layer: 2, at: 0.7, v: 4, s: 0.8, sail: false },
		{ layer: 3, at: 0.24, v: 5.5, s: 1.25, sail: false },
	];
	function printBoats(index) {
		for (const b of BOATS) {
			if (b.layer !== index) continue;
			const l = LAYERS[index], span = W + 320, x = ((((b.at * W + 160 - (T - 40) * b.v) % span) + span) % span) - 160;
			const surface = (px) => { let a = px; for (let i = 0; i < 9; i++) { water(l, a, 0); a += (px - out[0]) * 0.55; } return water(l, a, 0)[1]; };
			const s = b.s * clamp(H / 880, 0.75, 1.25), y = surface(x), tilt = Math.atan2(surface(x + 26 * s) - surface(x - 26 * s), 52 * s);
			ctx.save(); ctx.translate(x, y - 2 * s); ctx.rotate(clamp(tilt, -0.5, 0.5) * 0.85); ctx.scale(s, s);
			ctx.lineJoin = ctx.lineCap = "round"; ctx.strokeStyle = INK; ctx.lineWidth = 1.8 / Math.sqrt(s);
			if (b.sail) {
				const puff = 5 + 2.5 * Math.sin(T * 0.8 + b.at * 9);
				ctx.beginPath(); ctx.moveTo(4, -4); ctx.lineTo(4, -66); ctx.stroke();
				ctx.beginPath(); ctx.moveTo(-17, -62); ctx.lineTo(21, -62); ctx.quadraticCurveTo(21 - puff, -36, 20, -13); ctx.lineTo(-18, -13); ctx.quadraticCurveTo(-18 - puff * 1.6, -36, -17, -62); ctx.closePath();
				ctx.fillStyle = FOAM; ctx.fill(); ctx.stroke();
				ctx.save(); ctx.clip(); ctx.fillStyle = RED; ctx.fillRect(-40, -52, 80, 8); ctx.restore();
				ctx.lineWidth = 0.8; ctx.beginPath();
				for (const q of [-8, 1, 11]) { ctx.moveTo(q, -62); ctx.quadraticCurveTo(q - puff, -36, q, -13); } ctx.stroke(); ctx.lineWidth = 1.8;
			} else {
				for (let i = 0; i < 4; i++) {
					const px = -20 + i * 13, lean = Math.sin(T * 1.5 + b.at * 5) * 3;
					ctx.beginPath(); ctx.moveTo(px + 3, -8); ctx.lineTo(px - 13 - lean * 2, 9); ctx.stroke();
					ctx.beginPath(); ctx.moveTo(px - 5, -3); ctx.quadraticCurveTo(px - 4 + lean, -15, px + 2 + lean, -14); ctx.quadraticCurveTo(px + 8, -12, px + 7, -3); ctx.closePath();
					ctx.fillStyle = i % 2 ? "#31628a" : "#b9553b"; ctx.fill(); ctx.stroke();
					ctx.beginPath(); ctx.moveTo(px - 6 + lean, -15); ctx.lineTo(px + 1 + lean, -21); ctx.lineTo(px + 8 + lean, -15); ctx.closePath(); ctx.fillStyle = "#e2bd74"; ctx.fill(); ctx.stroke();
				}
			}
			ctx.beginPath(); ctx.moveTo(-52, -17); ctx.quadraticCurveTo(-36, -3, -14, -4); ctx.lineTo(32, -5); ctx.quadraticCurveTo(40, -6, 44, -12); ctx.lineTo(40, 5); ctx.quadraticCurveTo(0, 15, -30, 6); ctx.quadraticCurveTo(-45, 0, -52, -17); ctx.closePath();
			ctx.fillStyle = "#c08a4a"; ctx.fill(); ctx.stroke();
			ctx.lineWidth = 0.9; ctx.beginPath(); ctx.moveTo(-40, -5); ctx.quadraticCurveTo(-6, 5, 40, -2); ctx.moveTo(-31, 2); ctx.quadraticCurveTo(0, 10, 38, 2); ctx.stroke();
			ctx.restore();
		}
	}

	/* ---------- air: sun, mist, birds ---------- */
	function printSun() {
		const r = Math.min(H * 0.1, U * 0.075), x = X(0.915), y = H * 0.245 + Math.sin(T * 0.15) * 3;
		ctx.save(); ctx.beginPath(); ctx.arc(x, y, r, 0, TAU);
		const g = ctx.createLinearGradient(0, y - r, 0, y + r); g.addColorStop(0, "#b92f20"); g.addColorStop(0.6, RED); g.addColorStop(1, "#e2714c");
		ctx.fillStyle = g; ctx.fill(); ctx.clip();
		ctx.strokeStyle = "rgba(255,226,186,.22)"; ctx.lineWidth = 1.1;
		for (let i = -12; i < 13; i++) { ctx.beginPath(); for (let q = -r; q <= r; q += 8) ctx.lineTo(x + q, y + i * r * 0.09 + Math.sin(q * 0.05 + i * 0.7 + T * 0.35) * 2.2); ctx.stroke(); }
		ctx.restore();
	}
	function mist(x, y, w, r, fill) {
		const bar = (bx, by, bw) => { ctx.moveTo(bx + r, by); ctx.lineTo(bx + bw - r, by); ctx.arc(bx + bw - r, by + r, r, -Math.PI / 2, Math.PI / 2); ctx.lineTo(bx + r, by + 2 * r); ctx.arc(bx + r, by + r, r, Math.PI / 2, Math.PI * 1.5); };
		const bars = () => { ctx.beginPath(); bar(x, y, w); bar(x + w * 0.22, y + 2 * r - 1, w * 0.95); bar(x - w * 0.16, y + 4 * r - 2, w * 0.7); };
		bars(); ctx.strokeStyle = "rgba(26,36,56,.55)"; ctx.lineWidth = 2.4; ctx.stroke(); ctx.fillStyle = fill; ctx.fill();
	}
	function printAir() {
		const span = W + 700, go = (f, v) => ((((f * W + (T - 40) * v) % span) + span) % span) - 380;
		mist(go(0.98, 2.6), H * 0.292, 190, 7, "#f3e6c8");
		mist(go(0.36, 3.4), H * 0.4, 260, 8, "#f1dfbd");
		mist(go(0.68, 2), H * 0.145, 230, 6, "#e9e0c4");
		ctx.strokeStyle = INK; ctx.lineCap = "round"; ctx.lineJoin = "round";
		const fx = W + 120 - (((T - 40) * 17 + W * 0.42) % (W + 420)), fy = H * 0.2 + Math.sin(T * 0.21) * H * 0.03;
		for (let i = 0; i < 9; i++) {
			const x = fx + i * 25 + hash(i) * 22, y = fy + Math.abs(i - 3) * 13 + Math.sin(T * 0.8 + i) * 4, s = 7 + hash(i + 5) * 4;
			const flap = Math.sin(T * 5.2 + i * 1.3) * 0.7;
			ctx.lineWidth = 2.1; ctx.beginPath(); ctx.moveTo(x - s, y - s * 0.55 * flap - 2); ctx.quadraticCurveTo(x - s * 0.4, y - s * 0.6 * flap - 3, x, y); ctx.quadraticCurveTo(x + s * 0.4, y - s * 0.6 * flap - 3, x + s, y - s * 0.55 * flap - 2); ctx.stroke();
		}
	}

	function draw() {
		ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(still, 0, 0);
		ctx.setTransform(D, 0, 0, D, 0, 0);
		printSun(); printAir();
		LAYERS.forEach((l, i) => { if (i === 3) printGreatWave(); printBoats(i); printLayer(l); });
	}
	function size() {
		W = Math.max(1, innerWidth); H = Math.max(1, innerHeight); D = Math.min(devicePixelRatio || 1, 1.5);
		U = clamp(W, H * 0.95, H * 1.75);
		canvas.width = Math.round(W * D); canvas.height = Math.round(H * D);
		for (const l of LAYERS) l.s = clamp(H / 880, 0.6, 1.3);
		printStill(); printGrain(); draw();
	}
	addEventListener("resize", size);
	size();
	// The page can open before it has a size, without a resize event after.
	setInterval(() => { if (Math.max(1, innerWidth) !== W || Math.max(1, innerHeight) !== H) size(); }, 250);

	// 30 pictures a second: enough to roll, light on the machine.
	let before = 0, running = false;
	function loop(now) {
		if (reduced.matches) { running = false; draw(); return; }
		requestAnimationFrame(loop);
		if (now - before < 31) return;
		const dt = Math.min(0.08, (now - before) / 1000); before = now;
		energy += (target - energy) * dt * 0.5; T += dt * (0.55 + energy * 0.55);
		draw();
	}
	const start = () => { if (!running && !reduced.matches) { running = true; requestAnimationFrame(loop); } };
	reduced.addEventListener("change", start); start();

	// The sea gets up while the agent works, and settles when it is done.
	try {
		window.ytimesy.on("turn.started", () => { target = 1.22; });
		window.ytimesy.on("turn.finished", () => { target = 1; });
	} catch (_) { /* the sea rolls on without the events */ }
})();
