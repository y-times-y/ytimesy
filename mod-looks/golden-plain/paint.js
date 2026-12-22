// Brushes: seeded noise, colour ramps and a painter for puffy volumes (clouds, tree crowns).
const Paint = (() => {
	const rng = (seed) => () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
	const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
	const hash = (x, y) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
	const noise = (x, y) => {
		const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
		const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
		const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1);
		return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
	};
	const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
	const ramp = (stops) => {
		const s = stops.map(([p, c]) => [p, hex(c)]);
		return (t) => {
			if (t <= s[0][0]) return s[0][1];
			for (let i = 1; i < s.length; i++) if (t <= s[i][0]) {
				const k = (t - s[i - 1][0]) / (s[i][0] - s[i - 1][0]), a = s[i - 1][1], b = s[i][1];
				return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
			}
			return s[s.length - 1][1];
		};
	};
	const canvas = (w, h) => { const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };

	// roots: [{x, y, z, r}]. Smaller puffs bud from bigger ones; every pixel keeps its frontmost
	// puff and is lit from the low sun, then settled into a few soft-edged tones like gouache.
	function volume(w, h, roots, opt) {
		w = Math.round(w); h = Math.round(h);
		const R = rng(opt.seed), puffs = [];
		const bud = (p, root, depth) => {
			puffs.push({ ...p, root });
			if (!depth) return;
			const n = depth === 2 ? 9 : 5;
			for (let i = 0; i < n; i++) {
				const a = R() * 6.283, lift = R() * 0.75, r = p.r * (0.3 + R() * 0.24), reach = p.r * 0.86;
				bud({ x: p.x + Math.cos(a) * reach * Math.sqrt(1 - lift * lift), y: p.y + Math.sin(a) * reach * Math.sqrt(1 - lift * lift), z: p.z + lift * reach, r }, root, depth - 1);
			}
		};
		roots.forEach((r) => bud(r, r, 2));
		const Z = new Float32Array(w * h).fill(-1e9), L = new Float32Array(w * h), A = new Float32Array(w * h);
		const [lx, ly, lz] = opt.light || [0.74, -0.46, 0.49];
		for (const p of puffs) {
			const x0 = Math.max(0, Math.floor(p.x - p.r)), x1 = Math.min(w - 1, Math.ceil(p.x + p.r));
			const y0 = Math.max(0, Math.floor(p.y - p.r)), y1 = Math.min(h - 1, Math.ceil(p.y + p.r));
			const q = p.root;
			for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
				const dx = x - p.x, dy = y - p.y, d2 = dx * dx + dy * dy;
				if (d2 >= p.r * p.r) continue;
				const i = y * w + x, dz = Math.sqrt(p.r * p.r - d2), a = Math.min(1, p.r - Math.sqrt(d2));
				if (a > A[i]) A[i] = a;
				if (p.z + dz <= Z[i]) continue;
				Z[i] = p.z + dz;
				const s = (dx * lx + dy * ly + dz * lz) / p.r;
				const bx = clamp((x - q.x) / q.r, -1, 1), by = clamp((y - q.y) / q.r, -1, 1);
				const b = bx * lx + by * ly + Math.sqrt(Math.max(0, 1 - bx * bx - by * by)) * lz;
				L[i] = s * 0.42 + b * 0.5;
			}
		}
		const out = canvas(w, h), g = out.getContext("2d"), img = g.createImageData(w, h), D = img.data;
		const tone = ramp(opt.tones), steps = opt.steps || 5;
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			const i = y * w + x;
			if (!A[i]) continue;
			const n = noise(x / 9, y / 6) * 0.6 + noise(x / 34, y / 22) * 0.4 - 0.5;
			let t = clamp(0.36 + L[i] * 0.56 + n * 0.2 + (0.5 - y / h) * (opt.rise ?? 0.24) + ((x / w) - 0.5) * 0.16);
			const f = t * steps, k = Math.floor(f);
			t = (k + smooth(0.22, 0.78, f - k)) / steps;
			const c = tone(t), grain = (hash(x, y) - 0.5) * 7;
			let a = A[i];
			if (opt.fade) a *= 1 - smooth(1 - opt.fade, 1, y / h + n * 0.22);
			const o = i * 4;
			D[o] = c[0] + grain; D[o + 1] = c[1] + grain; D[o + 2] = c[2] + grain; D[o + 3] = a * 255;
		}
		g.putImageData(img, 0, 0);
		return out;
	}
	return { rng, clamp, smooth, noise, ramp, canvas, volume };
})();
