/**
 * Test support: a minimal TrueType font in which every printable ASCII
 * character is the same hollow box, the way a font that lacks the glyphs
 * draws them. Used by the self-check's tests and journeys to make "a font
 * with missing glyphs" without shipping a font file.
 */

function u16(value: number) {
	const out = new Uint8Array(2);
	new DataView(out.buffer).setUint16(0, value & 0xffff);
	return out;
}
function i16(value: number) {
	const out = new Uint8Array(2);
	new DataView(out.buffer).setInt16(0, value);
	return out;
}
function u32(value: number) {
	const out = new Uint8Array(4);
	new DataView(out.buffer).setUint32(0, value >>> 0);
	return out;
}
function join(parts: readonly Uint8Array[]) {
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}
function pad4(bytes: Uint8Array) {
	const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
	padded.set(bytes);
	return padded;
}
function checksum(bytes: Uint8Array) {
	const padded = pad4(bytes);
	const view = new DataView(padded.buffer);
	let sum = 0;
	for (let i = 0; i < padded.length; i += 4)
		sum = (sum + view.getUint32(i)) >>> 0;
	return sum;
}
function utf16be(text: string) {
	return join([...text].map((char) => u16(char.charCodeAt(0))));
}

const FIRST = 0x21;
const LAST = 0x7e;
const ADVANCE = 600;

/** The font's bytes (a valid sfnt; browsers load it from a data: URL). */
export function boxFontBytes(family = "Boxes"): Uint8Array {
	// Glyph 0 (.notdef) is empty; glyph 1 is a hollow box.
	const box = (() => {
		const outer = [
			[60, 0],
			[60, 700],
			[540, 700],
			[540, 0],
		];
		const inner = [
			[120, 60],
			[480, 60],
			[480, 640],
			[120, 640],
		];
		const points = [...outer, ...inner];
		let x = 0;
		let y = 0;
		const xs: Uint8Array[] = [];
		const ys: Uint8Array[] = [];
		for (const [px = 0, py = 0] of points) {
			xs.push(i16(px - x));
			ys.push(i16(py - y));
			x = px;
			y = py;
		}
		const glyph = join([
			i16(2),
			i16(60),
			i16(0),
			i16(540),
			i16(700),
			u16(3),
			u16(7),
			u16(0),
			new Uint8Array(points.length).fill(0x01),
			...xs,
			...ys,
		]);
		return glyph.length % 2 ? join([glyph, new Uint8Array(1)]) : glyph;
	})();
	const glyf = box;
	const loca = join([u16(0), u16(0), u16(box.length / 2)]);
	const numGlyphs = 2;
	const head = join([
		u32(0x00010000),
		u32(0x00010000),
		u32(0), // checkSumAdjustment, set below
		u32(0x5f0f3cf5),
		u16(0x000b),
		u16(1000),
		new Uint8Array(16),
		i16(60),
		i16(0),
		i16(540),
		i16(700),
		u16(0),
		u16(8),
		i16(2),
		i16(0),
		i16(0),
	]);
	const hhea = join([
		u32(0x00010000),
		i16(800),
		i16(-200),
		i16(0),
		u16(ADVANCE),
		i16(0),
		i16(60),
		i16(540),
		i16(1),
		i16(0),
		i16(0),
		new Uint8Array(8),
		i16(0),
		u16(numGlyphs),
	]);
	const maxp = join([
		u32(0x00010000),
		u16(numGlyphs),
		u16(8),
		u16(2),
		u16(0),
		u16(0),
		u16(2),
		u16(0),
		u16(0),
		u16(0),
		u16(0),
		u16(0),
		u16(0),
		u16(0),
		u16(0),
	]);
	const hmtx = join([u16(ADVANCE), i16(0), u16(ADVANCE), i16(60)]);
	// cmap: format 4, one segment FIRST..LAST (each to glyph 1 through the
	// glyph id array), then the 0xFFFF end.
	const segments = 2;
	const ids = LAST - FIRST + 1;
	const format4 = join([
		u16(4),
		u16(16 + segments * 8 + ids * 2),
		u16(0),
		u16(segments * 2),
		u16(4),
		u16(1),
		u16(0),
		u16(LAST),
		u16(0xffff),
		u16(0),
		u16(FIRST),
		u16(0xffff),
		u16(0),
		u16(1),
		u16(segments * 2),
		u16(0),
		...Array.from({ length: ids }, () => u16(1)),
	]);
	const cmap = join([u16(0), u16(1), u16(3), u16(1), u32(12), format4]);
	const names: [number, string][] = [
		[1, family],
		[2, "Regular"],
		[3, `${family} Regular`],
		[4, family],
		[6, family.replace(/\W/g, "")],
	];
	const strings = names.map(([, text]) => utf16be(text));
	let offset = 0;
	const records = names.map(([id], index) => {
		const length = strings[index]?.length ?? 0;
		const record = join([
			u16(3),
			u16(1),
			u16(0x409),
			u16(id),
			u16(length),
			u16(offset),
		]);
		offset += length;
		return record;
	});
	const name = join([
		u16(0),
		u16(names.length),
		u16(6 + names.length * 12),
		...records,
		...strings,
	]);
	const os2 = join([
		u16(4),
		i16(ADVANCE),
		u16(400),
		u16(5),
		u16(0),
		i16(650),
		i16(600),
		i16(0),
		i16(75),
		i16(650),
		i16(600),
		i16(0),
		i16(350),
		i16(50),
		i16(250),
		i16(0),
		new Uint8Array(10),
		u32(1),
		u32(0),
		u32(0),
		u32(0),
		new Uint8Array([0x4e, 0x4f, 0x4e, 0x45]),
		u16(0x40),
		u16(FIRST),
		u16(LAST),
		i16(800),
		i16(-200),
		i16(0),
		u16(800),
		u16(200),
		u32(1),
		u32(0),
		i16(500),
		i16(700),
		u16(0),
		u16(0x20),
		u16(1),
	]);
	const post = join([
		u32(0x00030000),
		u32(0),
		i16(-100),
		i16(50),
		u32(0),
		u32(0),
		u32(0),
		u32(0),
		u32(0),
	]);
	const tables: [string, Uint8Array][] = (
		[
			["OS/2", os2],
			["cmap", cmap],
			["glyf", glyf],
			["head", head],
			["hhea", hhea],
			["hmtx", hmtx],
			["loca", loca],
			["maxp", maxp],
			["name", name],
			["post", post],
		] as [string, Uint8Array][]
	).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	const count = tables.length;
	const searchRange = 2 ** Math.floor(Math.log2(count)) * 16;
	const header = join([
		u32(0x00010000),
		u16(count),
		u16(searchRange),
		u16(Math.floor(Math.log2(count))),
		u16(count * 16 - searchRange),
	]);
	let at = 12 + count * 16;
	const directory: Uint8Array[] = [];
	const bodies: Uint8Array[] = [];
	for (const [tag, bytes] of tables) {
		directory.push(
			join([
				new Uint8Array([...tag].map((char) => char.charCodeAt(0))),
				u32(checksum(bytes)),
				u32(at),
				u32(bytes.length),
			]),
		);
		const padded = pad4(bytes);
		bodies.push(padded);
		at += padded.length;
	}
	const font = join([header, ...directory, ...bodies]);
	// head.checkSumAdjustment makes the whole font sum to 0xB1B0AFBA.
	const headAt =
		12 +
		count * 16 +
		tables
			.slice(
				0,
				tables.findIndex(([tag]) => tag === "head"),
			)
			.reduce((sum, [, bytes]) => sum + pad4(bytes).length, 0);
	new DataView(font.buffer).setUint32(
		headAt + 8,
		(0xb1b0afba - checksum(font)) >>> 0,
	);
	return font;
}

/** A CSS rule that loads the box font under this family name. */
export function boxFontFace(family = "Boxes") {
	const bytes = boxFontBytes(family);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return `@font-face { font-family: "${family}"; src: url(data:font/ttf;base64,${btoa(binary)}) format("truetype"); }`;
}
