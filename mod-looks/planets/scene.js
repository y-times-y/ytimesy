// A 3D scene ray traced on the GPU at one sample per printed dot, then drawn as
// ordered dither in three inks. Tone runs 0 black, 0.5 orange, 1 cream.
(() => {
	const canvas = document.getElementById("film");
	const gl = canvas.getContext("webgl", { alpha: false, antialias: false, preserveDrawingBuffer: true });
	if (!gl) { document.body.className = "flat"; return; }
	const still = matchMedia("(prefers-reduced-motion: reduce)");

	const QUAD = "attribute vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }";

	const WORLD = `precision highp float;
	uniform vec2 uRes; uniform float uS, uF, uT, uWave;
	uniform vec3 uCam, uR, uU, uD, uSun;
	uniform vec4 uMoon[3]; uniform vec4 uFar[3];
	float hash(vec3 p){ p = fract(p * .3183099 + vec3(.71, .113, .419)); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
	float noise(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3. - 2. * f);
		return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
			mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z); }
	float ball(vec3 o, vec3 d, vec3 c, float r){ vec3 q = o - c; float b = dot(q, d), h = b * b - dot(q, q) + r * r;
		if (h < 0.) return -1.; h = sqrt(h); return -b - h > .001 ? -b - h : -1.; }
	vec3 spin(vec3 n, float a){ float c = cos(a), s = sin(a); return vec3(c * n.x - s * n.z, n.y, s * n.x + c * n.z); }
	// How much of the ring there is at a radius: broad bands with clean gaps.
	float ring(float r){
		float on = smoothstep(1.3, 1.34, r) * (1. - smoothstep(2.42, 2.45, r));
		on *= 1. - smoothstep(1.90, 1.915, r) * (1. - smoothstep(1.985, 2., r));
		on *= 1. - .85 * smoothstep(1.475, 1.485, r) * (1. - smoothstep(1.51, 1.52, r));
		on *= 1. - .9 * smoothstep(2.27, 2.28, r) * (1. - smoothstep(2.31, 2.32, r));
		return on; }
	float moonShade(vec3 p){ float s = 1.;
		for (int i = 0; i < 3; i++) if (uMoon[i].w > 0. && ball(p, uSun, uMoon[i].xyz, uMoon[i].w) > 0.) s = 0.;
		return s; }
	float craters(vec3 p){ vec3 c = floor(p), f = fract(p); float m = 9.;
		for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++) {
			vec3 g = vec3(float(x), float(y), float(z)), k = c + g;
			m = min(m, length(g + vec3(hash(k), hash(k + 7.), hash(k + 13.)) - f)); }
		return m; }
	void main(){
		vec2 uv = (gl_FragCoord.xy - .5 * uRes) / uS;
		vec3 d = normalize(uR * uv.x + uU * uv.y + uD * uF);
		float dust = noise(d * 2.6 + 4.) * .65 + noise(d * 7.) * .35;
		float tone = .2 * smoothstep(.5, .85, dust), t = 1e9, h;

		for (int i = 0; i < 3; i++) {
			h = ball(uCam, d, uFar[i].xyz, uFar[i].w);
			if (h > 0. && h < t) { t = h;
				vec3 n = (uCam + d * h - uFar[i].xyz) / uFar[i].w;
				float l = smoothstep(-.05, .8, dot(n, uSun)), a;
				if (i == 0) a = .62 + .38 * step(.5, fract(n.y * 3.2 + n.x * 1.1 + .35 * noise(n * 3. + uT * .1)));
				else if (i == 1) a = .5;
				else a = .55 + .45 * smoothstep(.35, .6, noise(n * 4.));
				tone = l * a; }
		}

		h = ball(uCam, d, vec3(0.), 1.);
		if (h > 0.) { t = h;
			vec3 n = uCam + d * h, m = spin(n, uT * .22);
			float w = noise(vec3(m.x * 2.4, m.y * 8., m.z * 2.4)), w2 = noise(vec3(m.x * 6., m.y * 20., m.z * 6.));
			float band = .5 + .5 * sin(n.y * 15. + 3.4 * w + .9 * w2);
			float a = .4 + .62 * smoothstep(.2, .8, band);
			vec3 e = (m - normalize(vec3(.8, -.3, .5))) * vec3(1., 1.9, 1.);
			float s = length(e);
			if (s < .36) a = mix(.35 + .65 * step(0., sin(s * 46. - uT * 3.)), a, smoothstep(.3, .36, s));
			float l = smoothstep(-.06, .82, dot(n, uSun));
			float q = -n.y / uSun.y;
			if (q > 0.) l *= 1. - .92 * ring(length((n + uSun * q).xz));
			if (l > 0.) l *= moonShade(n * 1.002);
			tone = l * a * 1.02;
			tone = max(tone, .42 * pow(1. - max(0., dot(n, -d)), 3.5));
		}

		for (int i = 0; i < 3; i++) if (uMoon[i].w > 0.) {
			h = ball(uCam, d, uMoon[i].xyz, uMoon[i].w);
			if (h > 0. && h < t) { t = h;
				vec3 n = (uCam + d * h - uMoon[i].xyz) / uMoon[i].w, m = spin(n, uT * .5);
				float c = craters(m * 2.3 + float(i) * 5.);
				float a = 1. - .5 * (1. - smoothstep(.3, .36, c)) - .18 * smoothstep(.5, .6, noise(m * 3.));
				tone = smoothstep(-.02, .6, dot(n, uSun)) * a;
				tone = max(tone, .3 * pow(1. - max(0., dot(n, -d)), 3.)); }
		}

		h = -uCam.y / d.y;
		if (h > .02 && h < t) {
			vec3 p = uCam + d * h; float r = length(p.xz), on = ring(r);
			if (on > 0.) {
				float g = .5 + .5 * sin(r * 74.) * .6 + .5 * (noise(vec3(r * 26., 3., 1.)) - .5);
				// Clumps orbit faster on the inside, so the ring visibly turns.
				float ang = atan(p.z, p.x) + uT * .9 / r;
				g += .5 * (noise(vec3(cos(ang) * 5., sin(ang) * 5., r * 12.)) - .5);
				float lit = .3 + .75 * clamp(g, 0., 1.);
				lit *= ball(p, uSun, vec3(0.), 1.) > 0. ? 0. : 1.;
				lit *= moonShade(p);
				lit += 1.1 * (1. - smoothstep(0., .13, abs(r - uWave)));
				tone = mix(tone, clamp(lit, 0., 1.), on * .94); }
		}
		gl_FragColor = vec4(clamp(tone, 0., 1.), 0., 0., 1.);
	}`;

	const DOT_V = `attribute vec4 a; attribute float k; uniform vec2 uRes; varying float vt, vk;
	void main(){ float s = a.z; vec2 c = floor(a.xy) + (mod(s, 2.) > .5 ? .5 : 0.);
		gl_Position = vec4(c / uRes * 2. - 1., 0., 1.); gl_PointSize = s; vt = a.w; vk = k; }`;
	const DOT_F = `precision mediump float; varying float vt, vk; uniform vec3 uSunV;
	void main(){ float t = vt;
		if (vk > .5) { vec2 q = gl_PointCoord * 2. - 1.; q.y = -q.y; float r = dot(q, q); if (r > 1.) discard;
			if (vk < 1.5) t = smoothstep(-.1, .7, dot(vec3(q, sqrt(1. - r)), uSunV)) * vt; }
		gl_FragColor = vec4(t, 0., 0., 1.); }`;

	const PRINT = `precision highp float;
	uniform sampler2D uTex; uniform vec2 uRes, uHit, uCore; uniform float uCell, uPulse, uBurst, uT;
	float b2(vec2 a){ a = floor(a); return fract(a.x / 2. + a.y * a.y * .75); }
	float bayer(vec2 a){ return b2(.5 * a) * .25 + b2(a); }
	void main(){
		vec2 px = gl_FragCoord.xy / uCell, c = floor(px), f = fract(px) - .5;
		vec2 v = c - uHit; float r = length(v), band = 0.;
		if (uPulse > 0.) band = 1. - smoothstep(0., 13., abs(r - uPulse));
		vec2 q = clamp(c - v / max(r, 1.) * band * 9., vec2(0.), uRes - 1.);
		float t = texture2D(uTex, (q + .5) / uRes).r;
		if (band > .45) t = 1. - t;
		if (uBurst > 0.) {
			vec2 o = c - uCore; float reach = length(o) / uRes.y;
			float ray = smoothstep(-.1, .3, sin(atan(o.y, o.x) * 12. + uT * .8));
			t = max(t, ray * uBurst * clamp(1.25 - reach * .75, 0., 1.)); }
		t = clamp(t, 0., 1.) * 2.;
		float lo = min(floor(t), 1.), k = t - lo;
		// Solid ink where the tone is full, round dots everywhere between.
		float dotOn = k > .95 ? 1. : k > bayer(c) + .04 ? 1. - smoothstep(.5 - 1. / uCell, .5, length(f)) : 0.;
		vec3 ink = vec3(.043, .031, .024), orange = vec3(1., .353, .078), cream = vec3(1., .937, .835);
		gl_FragColor = vec4(lo < .5 ? mix(ink, orange, dotOn) : mix(orange, cream, dotOn), 1.);
	}`;

	const program = (vs, fs) => {
		const p = gl.createProgram();
		for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
			const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
			if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
			gl.attachShader(p, s);
		}
		gl.linkProgram(p);
		const cache = {};
		return { p, u: (n) => (n in cache ? cache[n] : (cache[n] = gl.getUniformLocation(p, n))), a: (n) => gl.getAttribLocation(p, n) };
	};

	let world, dots, print, quad, cloud, tex, fbo;
	const MAX = 9000, data = new Float32Array(MAX * 5);
	const build = () => {
		world = program(QUAD, WORLD); dots = program(DOT_V, DOT_F); print = program(QUAD, PRINT);
		quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
		cloud = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, cloud);
		gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
		tex = gl.createTexture(); fbo = gl.createFramebuffer();
	};

	let W = 1, H = 1, S = 1, cell = 12;
	let sized = "";
	const sizeNow = () => innerWidth + "x" + innerHeight + "@" + devicePixelRatio;
	const resize = () => {
		const dpr = window.devicePixelRatio || 1;
		sized = sizeNow();
		canvas.width = Math.max(1, Math.round(innerWidth * dpr)); canvas.height = Math.max(1, Math.round(innerHeight * dpr));
		cell = Math.max(3, Math.round(Math.min(8, Math.max(5, innerWidth / 240)) * dpr));
		W = Math.ceil(canvas.width / cell); H = Math.ceil(canvas.height / cell); S = Math.max(H, W * 0.6) / 2;
		gl.bindTexture(gl.TEXTURE_2D, tex);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
		for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
		gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
	};

	// --- Small vector helpers
	const sin = Math.sin, cos = Math.cos, rnd = Math.random;
	const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
	const mad = (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
	const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
	const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
	const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
	const mix = (a, b, k) => a + (b - a) * k;

	// --- The state of the film
	const FOCAL = 1.9;
	let T = 6, speed = 1, kick = 0, clock = 0;
	let pulse = -1, burst = -1, wave = -1, nearMoon = null;
	let cam = [0, 0, 3], R, U, D, sun = [1, 0, 0], drift = [0, 0, 0];
	const running = new Set();
	const FAR = [[9, 1.7, -6, 2.5], [-10, -1.6, 5, 3.6], [2.5, 3.4, 12, 1.9]];
	let moons = [];
	const stars = Array.from({ length: 420 }, () => {
		const y = rnd() * 2 - 1, a = rnd() * 6.283, q = Math.sqrt(1 - y * y);
		return { d: [q * cos(a), y, q * sin(a)], s: rnd() < 0.14 ? 2 : 1, t: rnd() < 0.6 ? 1 : 0.5 };
	});
	const BOX = 2.6;
	const rocks = Array.from({ length: 130 }, () => ({ p: [rnd() * BOX, rnd() * BOX, rnd() * BOX], r: 0.004 + 0.02 * rnd() ** 3 }));
	let trail = [], trailAt = 0;

	const place = () => {
		const a = T * 0.13, r = 2.12 + 0.36 * sin(T * 0.19 + 0.6), el = 0.13 + 0.36 * sin(T * 0.21);
		const next = [r * cos(el) * cos(a), r * sin(el), r * cos(el) * sin(a)];
		drift = sub(next, cam); cam = next;
		const side = [-sin(a), 0, cos(a)];
		const aim = mad([0, 0.12 * sin(T * 0.17), 0], side, 0.42 * sin(T * 0.23 + 1));
		D = unit(sub(aim, cam));
		const r0 = unit(cross(D, [0, 1, 0])), u0 = cross(r0, D), roll = 0.3 + 0.22 * sin(T * 0.15);
		R = [0, 1, 2].map((i) => r0[i] * cos(roll) + u0[i] * sin(roll));
		U = [0, 1, 2].map((i) => u0[i] * cos(roll) - r0[i] * sin(roll));
		// The sun swings beside the camera, so the terminator and the ring shadow keep sweeping.
		const s = a + 0.85 + 0.65 * sin(T * 0.27), e = 0.36 + 0.16 * sin(T * 0.12);
		sun = [cos(e) * cos(s), sin(e), cos(e) * sin(s)];
		const m1 = a + T * 0.52, m2 = a - T * 0.23 + 2;
		moons = [
			[1.42 * cos(m1), 0.24 * sin(m1 * 1.3), 1.42 * sin(m1), 0.1],
			[2.95 * cos(m2), 0.7 * sin(m2), 2.95 * sin(m2), 0.27],
			nearMoon || [0, 0, 0, 0],
		];
	};
	const shipAt = (time) => {
		const a = time * 0.13 + 1.0 * sin(time * 0.43), r = 1.42 + 0.16 * sin(time * 0.31);
		return [r * cos(a), 0.52 * sin(time * 0.37 + 1), r * sin(a)];
	};
	const project = (p) => {
		const v = sub(p, cam), z = dot(v, D);
		return z < 0.04 ? null : [W / 2 + dot(v, R) / z * FOCAL * S, H / 2 + dot(v, U) / z * FOCAL * S, z];
	};
	const hidden = (p, far) => {
		const v = sub(p, cam), l = far ? 1e6 : Math.hypot(v[0], v[1], v[2]), d = unit(v);
		const hit = (c, r) => { const q = sub(cam, c), b = dot(q, d), h = b * b - dot(q, q) + r * r; if (h < 0) return false; const t = -b - Math.sqrt(h); return t > 0 && t < l; };
		if (hit([0, 0, 0], 1)) return true;
		for (const m of moons) if (m[3] > 0 && hit(m, m[3])) return true;
		if (!far) return false;
		for (const f of FAR) if (hit(f, f[3])) return true;
		const t = -cam[1] / d[1];
		if (t > 0) { const x = cam[0] + d[0] * t, z = cam[2] + d[2] * t, r = Math.hypot(x, z); if (r > 1.3 && r < 2.45) return true; }
		return false;
	};

	// --- Dots: "under" is the black keyline, "over" the ink on top of it
	let n = 0, over = [];
	const put = (x, y, s, t, k) => {
		if (n >= MAX || x < -40 || y < -40 || x > W + 40 || y > H + 40) return;
		data[n * 5] = x; data[n * 5 + 1] = y; data[n * 5 + 2] = Math.max(1, Math.round(s)); data[n * 5 + 3] = t; data[n * 5 + 4] = k || 0; n++;
	};
	const inked = (x, y, s, t, k) => { put(x, y, Math.round(s) + 2, 0, k ? 2 : 0); over.push([x, y, s, t, k]); };
	const flush = () => { for (const o of over) put(...o); over = []; };
	const tail = (x, y, dx, dy, len, size) => {
		for (let i = len; i >= 0; i--) { const q = 1 - i / len; inked(x - dx * i, y - dy * i, Math.max(1, size * q * q), q > 0.45 ? 1 : 0.5, 2); }
	};
	const craft = (x, y, dx, dy, big) => {
		for (let i = -2; i <= 3; i++) inked(x + dx * i * big, y + dy * i * big, i > 1 ? 1 : i > -1 ? 2 : 1, 1);
		for (const s of [-1, 1]) for (let i = 1; i <= 2; i++) inked(x - dx * i * big - dy * s * i * big, y - dy * i * big + dx * s * i * big, 2, 1);
	};

	// --- Something surprising every few seconds
	const acts = {
		comet() {
			const right = rnd() < 0.5, y0 = H * (0.55 + rnd() * 0.4), fall = 0.15 + rnd() * 0.25, l = Math.hypot(1, fall), size = 11;
			return { life: 2.6, draw(q) { const run = W + 110, x = -10 + run * q, dx = (right ? 1 : -1) / l; tail(right ? x : W - x, y0 - (x - W / 2) * fall, dx, -fall / l, 84, size); } };
		},
		moon() {
			const dir = rnd() < 0.5 ? 1 : -1, y = (rnd() - 0.5) * 0.5;
			return { life: 6, draw(q) { const x = dir * mix(-1.5, 1.5, q); nearMoon = [...mad(mad(mad(cam, D, 0.82), R, x), U, y + 0.12 * x), 0.2]; }, end() { nearMoon = null; } };
		},
		wave() { return { life: 2.8, draw(q) { wave = mix(1.2, 2.7, q); }, end() { wave = -1; } }; },
		impacts() {
			const face = unit(cam), list = Array.from({ length: 11 }, (_, i) => {
				const to = unit([face[0] + (rnd() - 0.5) * 1.3, face[1] + (rnd() - 0.5) * 1.3, face[2] + (rnd() - 0.5) * 1.3]);
				return { to, from: mad(mad(to, U, 1.3), R, 0.8), at: i * 0.055 };
			});
			return { life: 4, draw(q) {
				for (const m of list) {
					const k = (q - m.at) / 0.2; if (k < 0 || k > 2.4) continue;
					if (k < 1) for (let i = 14; i >= 0; i--) {
						const e = Math.max(0, k - i * 0.02), p = [0, 1, 2].map((j) => mix(m.from[j], m.to[j], e)), s = project(p);
						if (s && !hidden(mad(p, m.to, 0.01))) inked(s[0], s[1], i < 3 ? 3 : i < 8 ? 2 : 1, i < 8 ? 1 : 0.5);
					} else { const s = project(m.to), g = (k - 1) / 1.4; if (s && dot(m.to, sub(cam, m.to)) > 0) {
						const rad = 2 + 15 * Math.sqrt(g);
						if (g < 0.35) inked(s[0], s[1], 9 * (1 - g * 2), 1, 2);
						// Thrown rock: uneven rays, so it reads as an impact and not a target.
						for (let i = 0; i < 22; i++) { const e = rad * (0.4 + 0.8 * Math.abs(sin(i * i * 12.9 + 4))), b = i * 0.2856; inked(s[0] + cos(b) * e, s[1] + sin(b) * e, g < 0.3 ? 3 : g < 0.6 ? 2 : 1, i % 3 ? 1 : 0.5); }
					} }
				}
			} };
		},
		fleet() {
			const right = rnd() < 0.5 ? 1 : -1, y0 = H * (0.3 + rnd() * 0.4), up = (rnd() - 0.3) * 0.3, l = Math.hypot(1, up), dx = right / l, dy = up / l;
			return { life: 3.4, draw(q) {
				const e = q * q * (1.6 - 0.6 * q), x0 = W / 2 + right * (e * (W + 150) - W / 2 - 20);
				for (let i = -3; i <= 3; i++) {
					const b = Math.abs(i) * 11, x = x0 - dx * b - dy * i * 10, y = y0 + (x0 - W / 2) * right * up - dy * b + dx * i * 10;
					for (let j = 4; j < 34; j++) if (j % 5 < 3) inked(x - dx * j, y - dy * j, j < 14 ? 2 : 1, 0.5);
					craft(x, y, dx, dy, 1);
				}
			} };
		},
	};
	let deck = ["comet", "impacts", "moon", "fleet", "wave"], turn = 0, live = [], nextAct = 1.4;

	const paint = () => {
		n = 0;
		for (const s of stars) {
			const p = mad(cam, s.d, 50), q = project(p);
			if (q && q[0] > -2 && q[0] < W + 2 && q[1] > -2 && q[1] < H + 2 && !hidden(p, true)) put(q[0], q[1], s.s, s.t);
		}
		const fast = Math.min(5, 1 + Math.round((speed + kick - 1) * 2));
		for (const k of rocks) {
			const p = [0, 1, 2].map((i) => cam[i] + ((((k.p[i] - cam[i]) % BOX) + BOX) % BOX) - BOX / 2), q = project(p);
			if (!q || hidden(p)) continue;
			const size = Math.min(26, k.r / q[2] * FOCAL * S * 2);
			for (let i = fast - 1; i > 0; i--) { const e = project(mad(p, drift, i * 1.6)); if (e) put(e[0], e[1], Math.max(1, size * (1 - i / fast) * 0.7), 0.5); }
			if (size > 3) put(q[0], q[1], size + 2, 0, 2);
			put(q[0], q[1], size, 1, size > 3 ? 1 : 0);
		}
		// The ship and the trail it leaves in the world
		const keep = trail.length; let last = null;
		for (let i = 0; i < keep; i++) {
			const q = hidden(trail[i]) ? null : project(trail[i]), age = i / keep;
			if (q && last) {
				const steps = Math.min(24, Math.max(1, Math.ceil(Math.hypot(q[0] - last[0], q[1] - last[1]))));
				for (let j = 0; j < steps; j++) inked(mix(last[0], q[0], j / steps), mix(last[1], q[1], j / steps), age > 0.8 ? 3 : age > 0.4 ? 2 : 1, age > 0.55 ? 1 : 0.5);
			}
			last = q;
		}
		const here = shipAt(T), q = project(here), z = project(shipAt(T - 0.06));
		if (q && z && !hidden(here)) { const l = Math.hypot(q[0] - z[0], q[1] - z[1]) || 1; craft(q[0], q[1], (q[0] - z[0]) / l, (q[1] - z[1]) / l, q[2] < 0.75 ? 1.6 : 1.2); }
		flush();
		for (const a of live) if (a.draw) a.draw(Math.min(1, a.age / a.life));
		flush();
	};

	const attrib = (loc, size, stride, off) => { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off); };
	const render = () => {
		gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.viewport(0, 0, W, H);
		gl.useProgram(world.p); gl.bindBuffer(gl.ARRAY_BUFFER, quad); attrib(world.a("p"), 2, 0, 0);
		gl.uniform2f(world.u("uRes"), W, H); gl.uniform1f(world.u("uS"), S); gl.uniform1f(world.u("uF"), FOCAL);
		gl.uniform1f(world.u("uT"), T); gl.uniform1f(world.u("uWave"), wave);
		for (const [k, v] of [["uCam", cam], ["uR", R], ["uU", U], ["uD", D], ["uSun", sun]]) gl.uniform3fv(world.u(k), v);
		gl.uniform4fv(world.u("uMoon"), moons.flat()); gl.uniform4fv(world.u("uFar"), FAR.flat());
		gl.drawArrays(gl.TRIANGLES, 0, 3);

		gl.useProgram(dots.p); gl.bindBuffer(gl.ARRAY_BUFFER, cloud); gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, n * 5));
		attrib(dots.a("a"), 4, 20, 0); attrib(dots.a("k"), 1, 20, 16);
		gl.uniform2f(dots.u("uRes"), W, H); gl.uniform3f(dots.u("uSunV"), dot(sun, R), dot(sun, U), -dot(sun, D));
		gl.drawArrays(gl.POINTS, 0, n);
		gl.disableVertexAttribArray(dots.a("k")); gl.disableVertexAttribArray(dots.a("a"));

		gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height);
		gl.useProgram(print.p); gl.bindBuffer(gl.ARRAY_BUFFER, quad); attrib(print.a("p"), 2, 0, 0);
		gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(print.u("uTex"), 0);
		const core = project([0, 0, 0]) || [W / 2, H / 2];
		gl.uniform2f(print.u("uRes"), W, H); gl.uniform1f(print.u("uCell"), cell); gl.uniform1f(print.u("uT"), T);
		gl.uniform2f(print.u("uHit"), W * (innerWidth > 760 ? 0.595 : 0.5), H * 0.04); gl.uniform2f(print.u("uCore"), core[0], core[1]);
		gl.uniform1f(print.u("uPulse"), pulse >= 0 ? pulse * Math.hypot(W, H) * 0.75 : 0);
		gl.uniform1f(print.u("uBurst"), burst >= 0 ? Math.min(1, burst / 0.35) * Math.max(0, 1 - Math.max(0, burst - 0.35) / 2.2) : 0);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
	};

	const step = (dt) => {
		clock += dt;
		speed += ((running.size ? 2.1 : 1) - speed) * (1 - Math.exp(-dt * 1.6));
		kick *= Math.exp(-dt * 1.9);
		T += dt * (speed + kick);
		if (pulse >= 0 && (pulse += dt / 1.5) > 1.2) pulse = -1;
		if (burst >= 0 && (burst += dt) > 2.6) burst = -1;
		if (clock > nextAct) {
			live.push(Object.assign({ age: 0 }, acts[deck[turn++ % deck.length]]()));
			nextAct = clock + (running.size ? 3.8 : 5) + rnd() * 1.4;
		}
		for (const a of live) { a.age += dt; if (a.age >= a.life && a.end) a.end(); }
		live = live.filter((a) => a.age < a.life);
		// The trail is a fixed length of flight, longer while an agent works.
		while (trailAt < T) { trailAt = Math.max(trailAt + 0.05, T - 4); trail.push(shipAt(trailAt)); }
		const want = Math.round(70 + 40 * Math.min(1.5, speed + kick - 1));
		if (trail.length > want) trail.splice(0, Math.min(trail.length - want, 4));
		place();
	};

	let before = 0, frame = 0;
	const loop = (now) => {
		frame = 0;
		if (gl.isContextLost()) return;
		// 30 pictures a second: light on the machine.
		if (!still.matches && now - before < 31) { frame = requestAnimationFrame(loop); return; }
		// The app can open this page before it has a size, without a resize event after.
		if (sizeNow() !== sized) resize();
		const dt = Math.min(0.05, Math.max(0, (now - before) / 1000)); before = now;
		step(dt); paint(); render();
		if (!still.matches || innerWidth < 2) frame = requestAnimationFrame(loop);
	};
	const start = () => {
		if (frame) cancelAnimationFrame(frame);
		before = performance.now(); frame = requestAnimationFrame(loop);
	};

	build(); resize(); trailAt = T - 3.5; place(); start();
	addEventListener("resize", () => { resize(); if (still.matches) start(); });
	still.addEventListener("change", start);
	canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
	canvas.addEventListener("webglcontextrestored", () => { build(); resize(); start(); });

	if (window.ytimesy) {
		const id = (e) => (e && e.chatId) || "chat";
		ytimesy.on("message.sent", () => { if (still.matches) return; pulse = 0; kick = 5; });
		ytimesy.on("turn.started", (e) => { running.add(id(e)); });
		ytimesy.on("turn.finished", (e) => {
			running.delete(id(e)); if (still.matches) return;
			burst = 0; live.push(Object.assign({ age: 0 }, acts.fleet()));
			nextAct = Math.max(nextAct, clock + 4);
		});
	}
})();
