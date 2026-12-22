// Everything above the waterline that does not move by itself, painted once per window size.
const Sky = (() => {
	const { rng, noise, ramp, canvas, volume, clamp } = Paint;
	const CLOUD = [[0, "#6f86b8"], [0.22, "#8f9cc9"], [0.42, "#c0b0cf"], [0.58, "#efc3b4"], [0.76, "#ffdfae"], [1, "#fff8e2"]];
	const FAR = [[0, "#a9b3cf"], [0.4, "#d6bfc6"], [0.7, "#fbd3a8"], [1, "#ffeec8"]];

	function backdrop(W, H, S, hz, sun) {
		const c = canvas(W * S, H * S), g = c.getContext("2d"), R = rng(7);
		g.scale(S, S);
		const stops = [[0, "#2c6cab"], [0.2, "#4489bd"], [0.42, "#7db3c6"], [0.62, "#c4d0b6"], [0.78, "#f5d593"], [0.92, "#ffc26e"], [1, "#ffae62"]];
		const grad = g.createLinearGradient(0, 0, 0, hz);
		stops.forEach(([p, k]) => grad.addColorStop(p, k));
		g.fillStyle = grad; g.fillRect(0, 0, W, H);
		// Visible brushwork: each dab borrows the colour of a neighbouring height.
		const at = ramp(stops);
		for (let i = 0; i < 1500; i++) {
			const x = R() * W, y = R() * hz, k = at(clamp(y / hz + (R() - 0.5) * 0.1));
			g.globalAlpha = 0.1 + R() * 0.16;
			g.strokeStyle = `rgb(${k[0] | 0},${k[1] | 0},${k[2] | 0})`;
			g.lineWidth = 4 + R() * 15; g.lineCap = "round";
			const l = 30 + R() * 130, b = (R() - 0.5) * 16;
			g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + l / 2, y + b, x + l, y - 5 + R() * 4); g.stroke();
		}
		// High, combed cirrus.
		for (let i = 0; i < 170; i++) {
			const band = i % 4, x = W * (0.05 + band * 0.27) + R() * W * 0.26, y = hz * (0.08 + band * 0.045) + R() * hz * 0.1 - (x % 300) * 0.05;
			g.globalAlpha = 0.05 + R() * 0.13; g.strokeStyle = band % 2 ? "#fff3dc" : "#ffe6cf"; g.lineWidth = 1 + R() * 5;
			g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + 60, y - 12, x + 120 + R() * 90, y - 32 - R() * 12); g.stroke();
		}
		g.globalAlpha = 1;
		const glow = g.createRadialGradient(sun.x, sun.y, 0, sun.x, sun.y, H * 0.62);
		glow.addColorStop(0, "rgba(255,246,206,.98)"); glow.addColorStop(0.1, "rgba(255,226,150,.72)");
		glow.addColorStop(0.4, "rgba(255,190,110,.28)"); glow.addColorStop(1, "rgba(255,180,110,0)");
		g.fillStyle = glow; g.fillRect(0, 0, W, H);
		g.fillStyle = "#fffbe6"; g.beginPath(); g.arc(sun.x, sun.y, H * 0.036, 0, 7); g.fill();
		return c;
	}

	function tower(w, h, seed) {
		const R = rng(seed), roots = [], lean = (R() - 0.5) * 0.16;
		for (let i = 0; i < 30; i++) {
			const v = i / 29; // 0 at the base, 1 at the crown
			const half = (0.36 * Math.pow(1 - v, 0.75) + 0.08) * (0.8 + 0.35 * Math.sin(v * 9 + seed));
			const r = w * (0.07 + (1 - v) * 0.05 + R() * 0.035);
			roots.push({ x: clamp(w * (0.5 + lean * v + (R() * 2 - 1) * half), r * 1.35, w - r * 1.35), y: Math.max(r * 1.4, h * (0.92 - v * 0.76) + (R() - 0.5) * h * 0.06), z: R() * w * 0.12, r });
		}
		return volume(w, h, roots, { seed, tones: CLOUD, fade: 0.3 });
	}

	function bank(w, h, seed) {
		const R = rng(seed), roots = [];
		for (let i = 0; i < 24; i++) {
			const u = R(), r = h * (0.13 + R() * 0.15) * (0.55 + Math.sin(u * 3.14) * 0.6);
			roots.push({ x: clamp(u * w, r * 1.4, w - r * 1.4), y: h * 0.8 - R() * h * 0.42 * Math.sin(u * 3.14), z: R() * 14, r });
		}
		return volume(w, h, roots, { seed, tones: FAR, fade: 0.4, steps: 4 });
	}

	function clouds(W, H) {
		const k = H / 880;
		return [
			{ img: bank(430 * k, 120 * k, 11), x: 0.02, y: 0.46, v: 1.3 },
			{ img: bank(520 * k, 140 * k, 23), x: 0.4, y: 0.44, v: 1.3 },
			{ img: bank(380 * k, 100 * k, 31), x: 0.78, y: 0.475, v: 1.3 },
			{ img: tower(560 * k, 500 * k, 45), x: 0.13, y: 0.08, v: 2.6 },
			{ img: tower(720 * k, 560 * k, 58), x: 0.52, y: 0.015, v: 2.6 },
			{ img: tower(400 * k, 330 * k, 73), x: 0.95, y: 0.25, v: 2.6 },
			{ img: bank(330 * k, 110 * k, 87), x: 0.3, y: 0.3, v: 5.5 },
			{ img: bank(270 * k, 90 * k, 95), x: 0.86, y: 0.17, v: 5.5 },
		];
	}

	// Hills, the far sheet of water, and the pole line's haze.
	function land(W, S, hz, wl, k) {
		const top = 110 * k, c = canvas(W * S, (wl - hz + top) * S), g = c.getContext("2d"), R = rng(19);
		g.scale(S, S);
		[["#a7a9c4", "#dcb9ad", 78, 0.0026, 3], ["#7e93ad", "#c3ac9f", 50, 0.0045, 40], ["#58808a", "#8f9c84", 26, 0.009, 90]].forEach(([a, b, amp, f, o]) => {
			const ridge = (x) => top - 5 - (noise(x * f + o, o) * 0.75 + noise(x * f * 4 + o, 3) * 0.25) * amp * k;
			const fill = g.createLinearGradient(0, top - amp * k, 0, top);
			fill.addColorStop(0, a); fill.addColorStop(1, b);
			g.fillStyle = fill; g.beginPath(); g.moveTo(0, top);
			for (let x = 0; x <= W + 4; x += 4) g.lineTo(x, ridge(x));
			g.lineTo(W, top); g.fill();
			g.lineCap = "round";
			for (let i = 0; i < W / 9; i++) {
				const x = R() * W, y = ridge(x) + 3 + R() * amp * k * 0.4;
				g.strokeStyle = R() > 0.5 ? "rgba(255,218,160,.17)" : "rgba(60,80,130,.13)"; g.lineWidth = 2 + R() * 4;
				g.beginPath(); g.moveTo(x, y); g.lineTo(x + 8 + R() * 18, y + 3 + R() * 5); g.stroke();
			}
		});
		const w = g.createLinearGradient(0, top, 0, top + wl - hz);
		w.addColorStop(0, "#ffd694"); w.addColorStop(1, "#c9c3a8");
		g.fillStyle = w; g.fillRect(0, top - 1, W, wl - hz + 2);
		for (let i = 0; i < 90; i++) {
			g.fillStyle = R() > 0.4 ? "rgba(255,244,206,.6)" : "rgba(98,130,140,.35)";
			g.fillRect(R() * W, top + R() * (wl - hz), 20 + R() * 90, 1);
		}
		return { img: c, top };
	}

	function tree(k) {
		const w = 150 * k, h = 130 * k, R = rng(5), roots = [];
		for (let i = 0; i < 15; i++) {
			const a = R() * 6.283, d = Math.sqrt(R()) * 0.27, r = w * (0.1 + R() * 0.06);
			roots.push({ x: w * (0.5 + Math.cos(a) * d), y: h * (0.5 + Math.sin(a) * d * 0.85), z: R() * 16, r });
		}
		return volume(w, h, roots, { seed: 9, steps: 4, tones: [[0, "#1d4a4c"], [0.35, "#2f6b52"], [0.62, "#6d9550"], [0.85, "#cdbb5a"], [1, "#ffe08a"]] });
	}
	return { backdrop, clouds, land, tree };
})();
