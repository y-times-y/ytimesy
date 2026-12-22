// One fragment is one printed dot: the scene is ray-marched at dot resolution,
// lit, then cut to two inks with a Bayer matrix. The canvas is scaled up by a whole number.
window.FLIGHT_VERTEX = `#version 300 es
void main() {
	vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
	gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

window.FLIGHT_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
out vec4 outColor;

uniform vec2 uRes;
uniform float uTime;
uniform vec3 uCam;      // x, y, z (z wraps at PERIOD)
uniform vec3 uLook;     // yaw, pitch, roll
uniform vec3 uMoon;     // screen-space direction x, y and radius
uniform float uWork;    // 0..1 agents working
uniform float uSend;    // distance of the ring a sent message throws, or -1
uniform float uDone;    // 0..1 progress of the finish burst, or -1
uniform vec3 uEvent;    // kind, progress, seed
uniform vec4 uGlider[5];// x, y, size, bank
uniform vec3 uInk;
uniform vec3 uPaper;

const float PERIOD = 10240.0;
const float TAU = 6.2831853;
const float FAR = 330.0;

float hash(ivec2 p) {
	uvec2 q = uvec2(p) * uvec2(1597334673u, 3812015801u);
	uint n = (q.x ^ q.y) * 1597334673u;
	n ^= n >> 15; n *= 2246822519u; n ^= n >> 13;
	return float(n >> 8) * (1.0 / 16777215.0);
}
// Value noise whose lattice repeats every 'wrap' cells in z, so the flight never ends.
float noise(vec2 p, int wrap) {
	vec2 f = fract(p);
	ivec2 i = ivec2(floor(p));
	f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
	int z0 = i.y & (wrap - 1), z1 = (i.y + 1) & (wrap - 1);
	return mix(mix(hash(ivec2(i.x, z0)), hash(ivec2(i.x + 1, z0)), f.x),
		mix(hash(ivec2(i.x, z1)), hash(ivec2(i.x + 1, z1)), f.x), f.y);
}

float valley(float z) {
	float a = z * TAU / PERIOD;
	return 20.0 * sin(a * 19.0) + 9.0 * sin(a * 43.0 + 1.3);
}

float ridge(float n) { n = 1.0 - abs(n * 2.0 - 1.0); return n * n; }

float land(vec2 p, int octaves) {
	float off = abs(p.x - valley(p.y));
	float open = smoothstep(16.0, 120.0, off);
	vec2 q = p / 40.0;                       // 256 cells in PERIOD
	int wrap = 256;
	float h = 0.0, a = 1.0, carry = 1.0;
	for (int i = 0; i < octaves; i++) {
		float n = ridge(noise(q + vec2(float(i) * 17.3, 0.0), wrap));
		h += n * a * carry;
		carry = clamp(n * 1.5, 0.0, 1.0);
		a *= 0.48; q *= 2.0; wrap *= 2;
	}
	float isles = noise(p / 20.0 + 7.0, 512);
	return h * mix(3.0, 34.0, pow(open, 0.8)) - 3.9 + open * 2.0 + isles * isles * 3.0 * (1.0 - open);
}

// Cloud tops as a second surface: round billows that lean on the ranges and slide over them.
float cloud(vec2 p, float ground) {
	vec2 w = p + vec2(uTime * 8.0, 0.0);
	float m = noise(w / 80.0 + vec2(3.7, 0.0), 128);
	float cover = smoothstep(0.42, 0.62, m) * smoothstep(24.0, 70.0, abs(p.x - valley(p.y)));
	if (cover <= 0.0) return -50.0;
	float b = 0.0, a = 1.0;
	vec2 q = w / 20.0; int wrap = 512;
	for (int i = 0; i < 3; i++) {
		float n = abs(noise(q + vec2(uTime * 0.05 * float(i), 0.0), wrap) * 2.0 - 1.0);
		b += sqrt(1.0 - min(n * 1.15, 1.0)) * a;
		a *= 0.42; q *= 2.0; wrap *= 2;
	}
	return mix(-14.0, 9.0 + max(ground, 0.0) * 0.62, cover) + b * 5.5 * cover;
}

float surface(vec2 p, int octaves, out float isCloud) {
	float g = land(p, octaves);
	float c = cloud(p, g);
	isCloud = step(g, c);
	return max(g, c);
}

float disc(vec2 p, float r) { return step(dot(p, p), r * r); }
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

float craters(vec2 p) {
	float v = 0.0;
	for (int k = 0; k < 2; k++) {
		vec2 q = p * (k == 0 ? 2.4 : 5.2) + 11.0;
		ivec2 c = ivec2(floor(q));
		for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
			ivec2 o = c + ivec2(x, y);
			vec2 at = vec2(o) + 0.25 + 0.5 * vec2(hash(o), hash(o + 71));
			float r = 0.16 + 0.26 * hash(o + 37);
			vec2 d = (q - at) / r;
			float l = length(d);
			float bowl = smoothstep(1.0, 0.75, l) * clamp(0.55 - 0.6 * d.x, 0.0, 1.0);
			float rim = smoothstep(0.25, 0.0, abs(l - 1.05)) * clamp(-d.x, 0.0, 1.0);
			v += (bowl - rim * 0.5) * (k == 0 ? 0.6 : 0.36);
		}
	}
	return v;
}

// A whale, nose towards +x, about two units long. Returns tone, or -1 outside.
float whale(vec2 p, float beat) {
	p.y += 0.16 * p.x * p.x - 0.05;
	float u = clamp((p.x + 1.0) * 0.5, 0.0, 1.0);
	float w = 0.03 + 0.52 * pow(u, 1.25) * pow(1.0 - u, 0.42);
	float inside = step(abs(p.x), 1.0) * step(abs(p.y), w);
	float tone = p.y < -w * 0.25 ? 0.72 - 0.5 * step(0.62, fract(p.y * 22.0)) * step(0.45, u) : 0.0;
	vec2 t = p - vec2(-0.98, 0.0);
	t.y -= beat * 0.1;
	vec2 f1 = rot(0.75) * t - vec2(-0.2, 0.0), f2 = rot(-0.75) * t - vec2(-0.2, 0.0);
	float fluke = max(disc(f1 * vec2(1.0, 2.7), 0.24), disc(f2 * vec2(1.0, 2.7), 0.24));
	vec2 fin = rot(0.95 + beat * 0.25) * (p - vec2(0.22, -0.16)) - vec2(-0.24, 0.0);
	float flip = disc(fin * vec2(1.0, 3.6), 0.29);
	float eye = disc(p - vec2(0.62, -0.01), 0.022);
	if (eye > 0.5) return 1.0;
	if (flip > 0.5) return 0.12;
	if (inside > 0.5) return tone;
	return fluke > 0.5 ? 0.0 : -1.0;
}

bool tri(vec2 p, vec2 a, vec2 b, vec2 c) {
	vec2 ab = b - a, bc = c - b, ca = a - c;
	float s1 = ab.x * (p.y - a.y) - ab.y * (p.x - a.x);
	float s2 = bc.x * (p.y - b.y) - bc.y * (p.x - b.x);
	float s3 = ca.x * (p.y - c.y) - ca.y * (p.x - c.x);
	return (s1 >= 0.0 && s2 >= 0.0 && s3 >= 0.0) || (s1 <= 0.0 && s2 <= 0.0 && s3 <= 0.0);
}

float sky(vec2 s, vec3 rd, float horizon, out float glow) {
	vec2 d = s - uMoon.xy;
	float r = length(d) / uMoon.z;
	glow = exp(-max(r - 1.0, 0.0) * 1.35);
	// Deep ink overhead, open paper along the horizon.
	float lum = 0.05 + 0.42 * exp(-max(rd.y, 0.0) * 11.0) + 0.20 * glow;
	// Long bands of high cloud, sliding.
	float band = noise(vec2(s.x * 1.5 + uTime * 0.05, s.y * 9.0) + 40.0, 4096);
	band = smoothstep(0.60, 0.82, band) * smoothstep(0.02, 0.16, rd.y);
	lum += band * 0.30;
	// Stars: single dots.
	vec2 cell = floor(gl_FragCoord.xy / 9.0);
	vec2 at = floor(vec2(hash(ivec2(cell)), hash(ivec2(cell) + 91)) * 9.0);
	float star = hash(ivec2(cell) + 13);
	if (star > 0.86 && floor(mod(gl_FragCoord.xy, 9.0)) == at && rd.y > 0.16 && fract(star * 91.0 + uTime * 0.25) > 0.2) lum = 2.0;

	if (r < 1.0) {
		vec2 n = d / uMoon.z;
		float nz = sqrt(max(1.0 - dot(n, n), 0.0));
		vec2 m = n / (0.55 + 0.45 * nz);
		float seas = smoothstep(0.50, 0.68, noise(m * 1.7 + 21.0, 4096) * 0.65 + noise(m * 4.1 + 9.0, 4096) * 0.35);
		float lit = clamp(dot(vec3(n, nz), normalize(vec3(0.55, 0.35, 0.72))), 0.0, 1.0);
		lum = 0.52 + 0.90 * pow(lit, 0.8) - seas * 0.36 - craters(m) * 0.50;
	}
	return lum;
}

float bayer(ivec2 p) {
	int v = 0;
	for (int i = 0; i < 2; i++) {
		int x = (p.x >> i) & 1, y = (p.y >> i) & 1;
		v += ((x ^ y) * 2 + y) << (2 * (1 - i));
	}
	return (float(v) + 0.5) / 16.0;
}

void main() {
	vec2 s0 = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
	vec2 s = rot(uLook.z) * s0;
	vec3 rd = normalize(vec3(s.x, s.y + uLook.y, 0.86));
	rd.xz = rot(-uLook.x) * rd.xz;
	vec3 ro = uCam;

	float glow;
	float skyLum = sky(s0, rd, -uLook.y, glow);
	float lum = skyLum;

	vec3 toMoon = normalize(vec3(uMoon.x, max(uMoon.y + uLook.y, 0.02), 0.86));
	// The key light rakes from the moon's side, so every range has a lit and a dark face.
	vec3 key = normalize(vec3(0.62, 0.22 + 0.22 * clamp(uMoon.y + 0.3, 0.0, 0.7), 0.52));

	float t = 1.0, hit = -1.0, sea = 0.0, isCloud = 0.0, last = 1.0;
	for (int i = 0; i < 120; i++) {
		vec3 p = ro + rd * t;
		if (p.y > 62.0 && rd.y > 0.0) break;
		float h = max(surface(p.xz, 4, isCloud), 0.0);
		float d = p.y - h;
		if (d < 0.004 * t) { hit = t; break; }
		last = t;
		t += max(d * 0.42, 0.05 + t * 0.004);
		if (t > FAR) break;
	}
	if (hit > 0.0) {
		float lo = last, hi = hit;
		for (int i = 0; i < 5; i++) {
			float m = 0.5 * (lo + hi);
			vec3 p = ro + rd * m;
			if (p.y - max(surface(p.xz, 4, isCloud), 0.0) < 0.0) hi = m; else lo = m;
		}
		t = hi;
		vec3 p = ro + rd * t;
		float c0;
		int fine = t < 70.0 ? 6 : t < 140.0 ? 5 : 4;
		float h = surface(p.xz, fine, c0);
		float haze = 1.0 - exp(-pow(t / 190.0, 2.2) * 1.6);
		float hazeLum = 0.34 + 0.16 * glow;

		if (h < 0.06 && c0 < 0.5) {
			// Water: dark, ruffled, and carrying the moon in a long broken road.
			vec2 q = p.xz;
			float swell = noise(q * vec2(0.4, 1.6) + vec2(uTime * 0.5, 0.0), 16384)
				+ 0.6 * noise(q * vec2(0.8, 3.2) - vec2(uTime * 0.7, 0.0), 32768) - 0.8;
			float across = abs(s0.x - uMoon.x + swell * (0.12 + 1.5 / t)) ;
			float width = uMoon.z * (0.50 + 0.35 * swell);
			float up = smoothstep(-0.55, 0.0, uMoon.y + uMoon.z);
			float road = smoothstep(width, width * 0.35, across) * up;
			float fres = pow(1.0 - max(-rd.y, 0.0), 6.0);
			lum = 0.10 + 0.22 * fres + 0.16 * smoothstep(0.15, 0.5, swell) + road * (0.62 + 0.5 * swell);
			// Foam where the sea meets the land.
			float shore = land(p.xz, 4);
			lum += smoothstep(-1.0, -0.1, shore + 0.35 * sin(uTime * 1.6 + q.x)) * 0.6;
			lum = mix(lum, hazeLum, haze * 0.7);
		} else {
			float e = 0.10 + t * 0.006, c1;
			float hx = surface(p.xz + vec2(e, 0.0), fine, c1), hz = surface(p.xz + vec2(0.0, e), fine, c1);
			vec3 n = normalize(vec3(h - hx, e, h - hz));
			float diff = clamp(dot(n, key), 0.0, 1.0);
			float shade = 1.0;
			float st = 1.2;
			for (int i = 0; i < 14; i++) {
				vec3 q = p + key * st + vec3(0.0, 0.4, 0.0);
				float gap = q.y - surface(q.xz, 3, c1);
				shade = min(shade, clamp(0.5 + gap / (0.12 * st), 0.0, 1.0));
				st *= 1.32;
				if (shade < 0.02) break;
			}
			if (c0 > 0.5) {
				lum = 0.98 - 0.95 * pow(1.0 - n.y, 1.3) + 0.35 * diff * shade;
			} else {
				float strata = 0.06 * sin(h * 2.6 + noise(p.xz * 0.25, 8192) * 5.0);
				lum = 0.03 + 1.45 * smoothstep(0.05, 0.85, diff) * shade + 0.07 * n.y + 0.26 * max(dot(n, vec3(-0.77, 0.32, -0.55)), 0.0) + strata * step(0.1, diff * shade);
				lum += smoothstep(20.0, 34.0, h) * n.y * 0.22;
			}
			lum = mix(lum, hazeLum, haze * 0.82);
		}
		// Agents at work: level lines of light run outward over the land and sea.
		float pulse = fract(t / 46.0 - uTime * 0.55);
		lum += uWork * smoothstep(0.86, 1.0, pulse) * 0.75 * (1.0 - haze);
		// A sent message: one bright front races to the horizon, with a dark trough behind it.
		if (uSend >= 0.0) {
			float k = t - uSend;
			float w = 4.0 + uSend * 0.10;
			lum += smoothstep(w, 0.0, abs(k)) * 1.5;
			lum -= smoothstep(w * 2.2, 0.0, abs(k + w * 2.4)) * 0.6;
		}
	} else {
		t = FAR;
	}
	bool open = hit < 0.0;

	// ---- The surprises ----
	float kind = uEvent.x, u = uEvent.y, seed = uEvent.z;
	if (kind == 1.0 && open) {
		// Meteors
		for (int i = 0; i < 5; i++) {
			float k = float(i);
			float a = clamp((u - k * 0.13) / 0.42, 0.0, 1.0);
			if (a <= 0.0 || a >= 1.0) continue;
			vec2 from = vec2(0.95 - k * 0.36 + seed * 0.3, 0.62 + 0.05 * k);
			vec2 dir = normalize(vec2(-1.0, -0.42));
			vec2 q = s0 - (from + dir * a * 1.7);
			float along = -dot(q, dir), side = abs(dot(q, vec2(-dir.y, dir.x)));
			float len = 0.55;
			if (along > -0.012 && along < len && side < 0.020 * (1.0 - along / len)) lum = 1.4;
		}
	} else if (kind == 2.0) {
		// A whale leaps out of the sea and over the moon.
		float a = mix(-0.25, 3.45, u);
		vec2 at = vec2(uMoon.x - 0.10 + mix(-0.55, 0.55, u), -0.42 + 0.68 * sin(a));
		vec2 v = vec2(1.1, 0.68 * 3.7 * cos(a));
		vec2 q = rot(atan(v.y, v.x) * 0.72) * (s0 - at) / 0.25;
		float w = whale(q, sin(uTime * 5.0));
		if (w >= 0.0 && t > 30.0) lum = w;
		// Spray
		for (int i = 0; i < 14; i++) {
			float k = float(i), j = hash(ivec2(i, 5));
			float life = clamp(u * 3.2 - j * 0.4, 0.0, 1.0);
			vec2 o = vec2(uMoon.x - 0.62 + (j - 0.4) * 0.6 * life, -0.30 + (0.3 + 0.5 * hash(ivec2(i, 9))) * 1.6 * life * (1.0 - life));
			if (life > 0.0 && life < 1.0 && disc(s0 - o, 0.012) > 0.5) lum = 1.5;
		}
	} else if (kind == 3.0) {
		// Eclipse: a dark body crosses the moon and the land goes under.
		vec2 at = uMoon.xy + vec2(mix(2.3, -2.3, u) * uMoon.z, mix(0.25, -0.25, u) * uMoon.z);
		float cover = smoothstep(1.5, 0.1, length(at - uMoon.xy) / uMoon.z);
		float r = length(s0 - at) / (uMoon.z * 1.01);
		if (open) {
			vec2 d = s0 - uMoon.xy;
			float ang = atan(d.y, d.x);
			float rays = 0.5 + 0.5 * noise(vec2(ang * 5.0 + 40.0, uTime * 0.6), 4096);
			lum = mix(lum, 0.06 + 1.1 * rays * exp(-(length(d) / uMoon.z - 1.0) * 3.2), cover * step(uMoon.z, length(d)));
			if (r < 1.0) lum = 0.0;
		} else lum *= 1.0 - 0.72 * cover;
	} else if (kind == 4.0) {
		// Cranes cross close to the camera.
		for (int i = 0; i < 9; i++) {
			float k = float(i), wing = (k - 4.0);
			float size = 0.085 - abs(wing) * 0.006;
			vec2 at = vec2(mix(-1.35, 1.65, u) - abs(wing) * 0.13, 0.10 + wing * 0.055 + 0.12 * u + 0.012 * sin(uTime * 3.0 + k));
			vec2 q = (s0 - at) / size;
			float flap = sin(uTime * 7.0 + k * 0.9);
			vec2 root = vec2(0.0, 0.0);
			bool far = tri(q, vec2(0.25, 0.0), vec2(-0.30, 0.0), vec2(-0.35, 1.15 * flap));
			bool near = tri(q, vec2(0.32, 0.0), vec2(-0.30, 0.0), vec2(-0.55, 1.45 * flap - 0.1));
			bool body = tri(q, vec2(1.15, 0.10), vec2(-0.85, 0.05), vec2(-0.1, -0.20));
			if (near || body) lum = 1.4; else if (far) lum = 0.0;
			else if (tri((s0 - at - vec2(0.008, -0.010)) / size, vec2(1.2, 0.1), vec2(-0.9, 0.05), vec2(-0.1, -0.24))) lum = 0.0;
		}
	} else if (kind == 5.0) {
		// Lightning: the print turns to its negative, once, opening out from the bolt and closing again.
		float x = uMoon.x - 0.75 + seed * 0.3, y = s0.y;
		float path = x + 0.10 * (noise(vec2(y * 7.0 + seed * 50.0, 1.0) + 60.0, 4096) - 0.5) + 0.03 * (noise(vec2(y * 31.0, 3.0) + 60.0, 4096) - 0.5);
		float reach = 2.4 * smoothstep(0.0, 0.30, u) * (1.0 - smoothstep(0.55, 1.0, u));
		float away = abs(s0.x - path);
		if (away < reach) lum = open ? 1.05 - lum * 0.8 : lum * 1.35;
		if (t > 90.0 && away < 0.010 && reach > 0.02) lum = -0.2;
	}

	// An agent finished: the moon rings like a bell.
	if (uDone >= 0.0) {
		vec2 d = s0 - uMoon.xy;
		float l = length(d), front = uDone * 2.3;
		float fade = 1.0 - smoothstep(0.55, 1.0, uDone);
		float rings = 0.5 + 0.5 * cos((l - uMoon.z) * 42.0 - uDone * 34.0);
		if (open && l > uMoon.z) lum = mix(lum, rings * 1.15, fade * step(l, front + uMoon.z));
		lum += (smoothstep(0.07, 0.0, abs(l - front)) + smoothstep(0.045, 0.0, abs(l - front * 0.72))) * 1.3 * fade;
	}

	// One paper glider flies ahead for each agent at work.
	for (int i = 0; i < 5; i++) {
		vec4 g = uGlider[i];
		if (g.z <= 0.0) continue;
		vec2 q = rot(g.w) * (s0 - g.xy) / g.z;
		bool left = tri(q, vec2(0.0, 0.62), vec2(-1.0, -0.42), vec2(-0.10, -0.20));
		bool right = tri(q, vec2(0.0, 0.62), vec2(1.0, -0.42), vec2(0.10, -0.20));
		bool keel = tri(q, vec2(0.0, 0.62), vec2(-0.12, -0.20), vec2(0.03, -0.62)) || tri(q, vec2(0.0, 0.62), vec2(0.10, -0.20), vec2(0.03, -0.62));
		bool edge = tri(q, vec2(0.0, 0.92), vec2(-1.30, -0.58), vec2(1.30, -0.58));
		if (right || left) lum = right ? 1.5 : 0.80;
		else if (keel) lum = 0.0;
		else if (edge) lum = 0.0;
	}

	lum = clamp((lum - 0.5) * 1.12 + 0.5, 0.0, 1.0);
	outColor = vec4(lum > bayer(ivec2(gl_FragCoord.xy)) ? uPaper : uInk, 1.0);
}`;
