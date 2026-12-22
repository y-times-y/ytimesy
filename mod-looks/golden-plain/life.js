// The things that move: train, birds, grass, seeds.
const Life = (() => {
	const { rng, noise } = Paint;
	const INK = "#2d3a55";

	function box(g, x, y, w, h, r, fill) { g.fillStyle = fill; g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); }

	// One car, 128 x 34 units, standing on y = 0.
	function car(g, x, front, t) {
		g.save(); g.translate(x, Math.sin(t * 7 + x) * 0.3);
		box(g, 12, -7, 26, 6, 2, "#26304a"); box(g, 90, -7, 26, 6, 2, "#26304a");
		g.fillStyle = "#55607c";
		for (const wx of [18, 32, 96, 110]) { g.beginPath(); g.arc(wx, -2.8, 2.9, 0, 7); g.fill(); }
		box(g, 0, -36, 128, 30, front ? [5, 11, 3, 3] : [5, 5, 3, 3], "#f8e6bd"); // cream
		g.fillStyle = "#d2553a"; g.fillRect(0, -17, 128, 9); // persimmon skirt
		g.fillStyle = "#a83c33"; g.fillRect(0, -9, 128, 2.6);
		g.fillStyle = "#fff6d8"; g.fillRect(0, -18.6, 128, 1.4);
		box(g, 3, -39.5, front ? 118 : 122, 5, 2.5, "#3f6873"); // roof
		box(g, 40, -42.5, 28, 4, 1.5, "#5b8389");
		for (let i = 0; i < 7; i++) {
			if (i === 1 || i === 5) { box(g, 7 + i * 16.4, -32, 11, 23, 1.5, "#e6c78f"); box(g, 9 + i * 16.4, -30, 7, 10, 1, "#ffd772"); continue; }
			box(g, 7 + i * 16.4, -31.5, 12.5, 11, 2, "#5e6a7c"); box(g, 8 + i * 16.4, -30.5, 10.5, 9, 1.4, "#ffd976");
			if ((i * 5 + (front ? 1 : 0)) % 3 === 0) { // a passenger looking out
				g.fillStyle = "#7a4a45"; g.beginPath(); g.arc(13 + i * 16.4, -25.2, 2.3, 0, 7); g.fill(); g.fillRect(10 + i * 16.4, -23.4, 6, 2);
			}
		}
		if (front) { box(g, 122, -31, 5, 11, 1.5, "#ffe9a8"); g.fillStyle = "#fffbe0"; g.beginPath(); g.arc(126.5, -13, 2.2, 0, 7); g.fill(); }
		g.fillStyle = "rgba(255,240,190,.75)"; g.fillRect(6, -39.5, 112, 1); // sun along the roof
		g.restore();
	}
	const TRAIN = 262;
	function train(g, x, y, k, t) {
		g.save(); g.translate(x, y); g.scale(k, k);
		g.strokeStyle = INK; g.lineWidth = 2; g.beginPath(); g.moveTo(126, -9); g.lineTo(136, -9); g.stroke();
		car(g, 0, false, t); car(g, 134, true, t);
		g.strokeStyle = "#3a4763"; g.lineWidth = 1.2; g.beginPath(); // pantograph
		g.moveTo(180, -42); g.lineTo(188, -50); g.lineTo(180, -58); g.moveTo(172, -58); g.lineTo(190, -58); g.stroke();
		const beam = g.createLinearGradient(262, 0, 360, 0);
		beam.addColorStop(0, "rgba(255,247,196,.6)"); beam.addColorStop(1, "rgba(255,247,196,0)");
		g.fillStyle = beam; g.beginPath(); g.moveTo(261, -15); g.lineTo(360, -24); g.lineTo(360, 0); g.lineTo(261, -11); g.fill();
		g.restore();
	}

	// Low trestle, poles and sagging wires.
	function track(g, W, y, k) {
		g.fillStyle = "#3d4a5e"; g.fillRect(0, y, W, 2.4 * k);
		g.fillStyle = "#ffdf9f"; g.fillRect(0, y - 0.6, W, 1);
		g.fillStyle = "#4c5566"; for (let x = 6; x < W; x += 17 * k) g.fillRect(x, y + 2 * k, 2.6 * k, 6 * k);
		const gap = 205 * k, tall = 76 * k; g.lineCap = "butt";
		for (let x = gap * 0.3; x < W + gap; x += gap) {
			g.strokeStyle = "#414a5e"; g.lineWidth = 2.6 * k;
			g.beginPath(); g.moveTo(x, y); g.lineTo(x, y - tall); g.stroke();
			g.lineWidth = 1.8 * k; g.beginPath(); g.moveTo(x - 10 * k, y - tall + 6 * k); g.lineTo(x + 10 * k, y - tall + 6 * k); g.moveTo(x, y - 60 * k); g.lineTo(x + 15 * k, y - 60 * k); g.stroke();
			g.strokeStyle = "rgba(55,64,88,.7)"; g.lineWidth = 0.9; g.beginPath();
			for (const o of [-9, 9]) { g.moveTo(x - gap + o * k, y - tall + 5 * k); g.quadraticCurveTo(x - gap / 2 + o * k, y - tall + 19 * k, x + o * k, y - tall + 5 * k); }
			g.moveTo(x - gap, y - 59 * k); g.lineTo(x + 15 * k, y - 59 * k); g.stroke();
		}
	}

	function birds(g, W, H, t) {
		g.strokeStyle = "rgba(44,58,92,.8)"; g.lineCap = "round";
		for (let i = 0; i < 7; i++) {
			const x = ((t * 13 + i * 27 + (i % 3) * 14) % (W + 300)) - 150, y = H * 0.23 + Math.abs(i - 3) * 11 + Math.sin(t * 0.5 + i) * 7 - x * 0.03;
			const f = Math.sin(t * 6 + i * 1.3) * (Math.sin(t * 0.7 + i) > -0.2 ? 1 : 0.15), s = 5 + (i % 3);
			g.lineWidth = 1.5; g.beginPath(); g.moveTo(x - s * 1.5, y - f * s * 0.8); g.quadraticCurveTo(x - s * 0.5, y - s * 0.45, x, y); g.quadraticCurveTo(x + s * 0.5, y - s * 0.45, x + s * 1.5, y - f * s * 0.8); g.stroke();
		}
	}

	function meadow(W, k) {
		const R = rng(77), layers = [];
		const defs = [
			{ step: 5.5, tall: 104, wide: 4.4, tones: [["#2f6a5b", "#b9ad54"], ["#3b7a5c", "#dcc163"], ["#28605a", "#8fa257"]] },
			{ step: 5, tall: 82, wide: 5.6, tones: [["#123c40", "#4f8a4c"], ["#184a45", "#87a34c"], ["#0f3338", "#2f6e4c"]] },
		];
		defs.forEach((d, n) => {
			const blades = d.tones.map(() => []), heads = [], flowers = [];
			for (let x = -30; x < W + 30; x += d.step * (0.5 + R())) {
				const edge = Math.pow(Math.abs(x / W - 0.55) * 2, 1.7); // low in the middle, tall at the sides
				const h = d.tall * k * (0.38 + edge * 0.75 + noise(x / 60, n * 9) * 0.5) * (0.6 + R() * 0.6);
				const b = { x, h, w: d.wide * (0.6 + R() * 0.7), lean: (R() - 0.35) * 0.35, p: R() * 6.28 };
				blades[(R() * d.tones.length) | 0].push(b);
				if (R() < 0.075) heads.push({ ...b, h: h * 1.35 });
				else if (R() < 0.07) flowers.push({ ...b, h: h * 1.08, c: ["#fff4da", "#f2734d", "#ffcf5a", "#f7a3a0"][(R() * 4) | 0], r: 2.6 + R() * 2.2 });
			}
			layers.push({ ...d, blades, heads, flowers });
		});
		return layers;
	}

	function wind(x, t, gust) {
		return (Math.sin(x * 0.0055 - t * 1.25) * 0.55 + Math.sin(x * 0.014 - t * 2.1 + 1) * 0.28 + Math.sin(x * 0.05 - t * 3.4) * 0.1 + 0.35) * gust;
	}
	function tip(b, t, gust) {
		const s = b.lean + wind(b.x, t, gust) * 0.52 + Math.sin(t * 2.6 + b.p) * 0.035;
		return [b.x + b.h * s, -b.h * (1 - Math.min(0.4, s * s * 0.42))];
	}
	function grass(g, layers, H, k, t, gust) {
		for (const l of layers) {
			g.save(); g.translate(0, H + 6);
			l.blades.forEach((set, i) => {
				const f = g.createLinearGradient(0, 0, 0, -l.tall * k * 1.15);
				f.addColorStop(0, l.tones[i][0]); f.addColorStop(0.35, l.tones[i][0]); f.addColorStop(1, l.tones[i][1]);
				g.fillStyle = f; g.beginPath();
				for (const b of set) {
					const [x, y] = tip(b, t, gust), my = -b.h * 0.55, mx = b.x + (x - b.x) * 0.22;
					g.moveTo(b.x - b.w / 2, 0); g.quadraticCurveTo(mx - b.w / 2, my, x, y); g.quadraticCurveTo(mx + b.w / 2, my, b.x + b.w / 2, 0);
				}
				g.fill();
			});
			g.strokeStyle = l.tones[1][1]; g.lineWidth = 1.2; g.lineCap = "round"; g.beginPath();
			for (const b of [...l.heads, ...l.flowers]) { const [x, y] = tip(b, t, gust); g.moveTo(b.x, 0); g.quadraticCurveTo(b.x + (x - b.x) * 0.2, y * 0.6, x, y); }
			g.stroke();
			g.fillStyle = "#f0cf7d"; g.beginPath(); // foxtails, heavy with sun
			for (const b of l.heads) { const [x, y] = tip(b, t, gust), a = 0.5 + wind(b.x, t, gust) * 0.7; g.moveTo(x, y); g.ellipse(x + Math.sin(a) * 8 * k, y - Math.cos(a) * 5 * k, 2.5 * k, 10 * k, a, 0, 6.3); }
			g.fill();
			for (const b of l.flowers) {
				const [x, y] = tip(b, t, gust); g.fillStyle = b.c; g.beginPath();
				for (let i = 0; i < 5; i++) { const a = i * 1.257 + b.p; g.moveTo(x, y); g.arc(x + Math.cos(a) * b.r, y + Math.sin(a) * b.r * 0.8, b.r * 0.72, 0, 7); }
				g.fill(); g.fillStyle = "#d98a2b"; g.beginPath(); g.arc(x, y, b.r * 0.5, 0, 7); g.fill();
			}
			g.restore();
		}
	}

	const R = rng(3), fluff = Array.from({ length: 34 }, () => ({ x: R(), y: R(), v: 0.6 + R(), r: 1 + R() * 1.8, p: R() * 6 }));
	function seeds(g, W, H, t, blown) {
		for (const f of fluff) {
			const x = ((f.x * W + blown * 26 * f.v) % (W + 40)) - 20, y = H * (0.25 + f.y * 0.68) + Math.sin(t * 0.6 * f.v + f.p) * 22;
			g.globalAlpha = 0.45 + 0.4 * Math.sin(t * 1.3 + f.p); g.fillStyle = "#fff6d5";
			g.beginPath(); g.arc(x, y, f.r, 0, 7); g.fill();
		}
		g.globalAlpha = 1;
	}
	return { train, TRAIN, track, birds, meadow, grass, seeds };
})();
