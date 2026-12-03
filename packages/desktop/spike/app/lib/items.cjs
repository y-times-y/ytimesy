// Realistic item generator: size mix from the design doc's measured anchors
// (a 6,865-item chat was 13 MB of jsonb: about 2 KB average, a long tail).
"use strict";
const WORDS = "refactor module function return value async await server client route handler test failing patch commit branch deploy build config token cache stream buffer parse render update delete create fetch queue worker thread lease turn item chat".split(" ");

function rng(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32); }

function text(r, bytes) {
	const out = [];
	let n = 0;
	while (n < bytes) { const w = WORDS[Math.floor(r() * WORDS.length)] + (r() < 0.1 ? "_" + Math.floor(r() * 999) : ""); out.push(w); n += w.length + 1; }
	return out.join(" ");
}

/** sizes: 70% ~1 KB, 25% ~5 KB, 4% ~50 KB, 1% ~200 KB */
function sizeFor(r) {
	const x = r();
	if (x < 0.7) return 600 + Math.floor(r() * 800);
	if (x < 0.95) return 3000 + Math.floor(r() * 4000);
	if (x < 0.99) return 30000 + Math.floor(r() * 40000);
	return 150000 + Math.floor(r() * 100000);
}

function makeItems(n, seed = 1, fixedBytes = 0) {
	const r = rng(seed);
	const items = [];
	for (let i = 0; i < n; i++) {
		const bytes = fixedBytes || sizeFor(r);
		items.push({ id: `it_${i}`, kind: i % 5 === 0 ? "user" : i % 5 === 1 ? "tool_call" : i % 5 === 2 ? "tool_result" : "assistant", text: text(r, bytes) });
	}
	return items;
}

module.exports = { makeItems, rng, text };
