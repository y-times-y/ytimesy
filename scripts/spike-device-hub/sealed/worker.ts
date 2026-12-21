// Sealed box in a Worker (WebCrypto): X25519 + HKDF-SHA256 + AES-256-GCM.
// format: 0x01 | epk(32) | nonce(12) | ciphertext | tag(16)
// key  = HKDF(ikm = X25519(eph_priv, rcpt_pub), salt = epk || rcpt_pub, info = "ytimesy-sealed-v1")
// aad  = 0x01 | epk | context   (context = e.g. deviceId|chatId|messageId, so a row cannot be replayed elsewhere)
const b64 = (u: Uint8Array) => {
	let s = "";
	for (let i = 0; i < u.length; i += 8192)
		s += String.fromCharCode(...u.subarray(i, i + 8192));
	return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64u = (u: Uint8Array) =>
	b64(u).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) =>
	unb64(
		s.replace(/-/g, "+").replace(/_/g, "/") +
			"=".repeat((4 - (s.length % 4)) % 4),
	);
const INFO = new TextEncoder().encode("ytimesy-sealed-v1");

async function aesKey(
	shared: ArrayBuffer,
	epk: Uint8Array,
	rcptPub: Uint8Array,
) {
	const salt = new Uint8Array(64);
	salt.set(epk, 0);
	salt.set(rcptPub, 32);
	const ikm = await crypto.subtle.importKey("raw", shared, "HKDF", false, [
		"deriveKey",
	]);
	return crypto.subtle.deriveKey(
		{ name: "HKDF", hash: "SHA-256", salt, info: INFO },
		ikm,
		{ name: "AES-GCM", length: 256 },
		false,
		["encrypt", "decrypt"],
	);
}
const header = (epk: Uint8Array, ctx: Uint8Array) => {
	const h = new Uint8Array(33 + ctx.length);
	h[0] = 1;
	h.set(epk, 1);
	h.set(ctx, 33);
	return h;
};

export async function seal(
	rcptPub: Uint8Array,
	plaintext: Uint8Array,
	context: Uint8Array,
	fixed?: { ephD: string; ephX: string; nonce: Uint8Array },
) {
	let epk: Uint8Array, ephPriv: CryptoKey;
	if (fixed) {
		epk = unb64u(fixed.ephX);
		ephPriv = await crypto.subtle.importKey(
			"jwk",
			{ kty: "OKP", crv: "X25519", d: fixed.ephD, x: fixed.ephX },
			{ name: "X25519" },
			false,
			["deriveBits"],
		);
	} else {
		const kp = (await crypto.subtle.generateKey({ name: "X25519" }, true, [
			"deriveBits",
		])) as CryptoKeyPair;
		epk = new Uint8Array(
			(await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer,
		);
		ephPriv = kp.privateKey;
	}
	const rcpt = await crypto.subtle.importKey(
		"raw",
		rcptPub,
		{ name: "X25519" },
		false,
		[],
	);
	const shared = await crypto.subtle.deriveBits(
		{ name: "X25519", public: rcpt },
		ephPriv,
		256,
	);
	const key = await aesKey(shared, epk, rcptPub);
	const nonce = fixed?.nonce ?? crypto.getRandomValues(new Uint8Array(12));
	const ct = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: "AES-GCM", iv: nonce, additionalData: header(epk, context) },
			key,
			plaintext,
		),
	); // includes the 16-byte tag
	const out = new Uint8Array(1 + 32 + 12 + ct.length);
	out[0] = 1;
	out.set(epk, 1);
	out.set(nonce, 33);
	out.set(ct, 45);
	return out;
}

export async function open(
	rcptJwk: { d: string; x: string },
	sealed: Uint8Array,
	context: Uint8Array,
) {
	if (sealed[0] !== 1) throw new Error("version");
	const epk = sealed.slice(1, 33),
		nonce = sealed.slice(33, 45),
		ct = sealed.slice(45);
	const priv = await crypto.subtle.importKey(
		"jwk",
		{ kty: "OKP", crv: "X25519", ...rcptJwk },
		{ name: "X25519" },
		false,
		["deriveBits"],
	);
	const peer = await crypto.subtle.importKey(
		"raw",
		epk,
		{ name: "X25519" },
		false,
		[],
	);
	const shared = await crypto.subtle.deriveBits(
		{ name: "X25519", public: peer },
		priv,
		256,
	);
	const key = await aesKey(shared, epk, unb64u(rcptJwk.x));
	return new Uint8Array(
		await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv: nonce, additionalData: header(epk, context) },
			key,
			ct,
		),
	);
}

export default {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const body = (await request.json()) as Record<string, string>;
		try {
			if (url.pathname === "/seal") {
				const fixed = body.ephD
					? { ephD: body.ephD, ephX: body.ephX, nonce: unb64(body.nonce) }
					: undefined;
				const t = performance.now();
				const out = await seal(
					unb64u(body.rcptX),
					unb64(body.plaintext),
					new TextEncoder().encode(body.context),
					fixed,
				);
				return Response.json({ sealed: b64(out), ms: performance.now() - t });
			}
			if (url.pathname === "/open") {
				const out = await open(
					{ d: body.d, x: body.x },
					unb64(body.sealed),
					new TextEncoder().encode(body.context),
				);
				return Response.json({ plaintext: b64(out) });
			}
			if (url.pathname === "/primitives") {
				// RFC 7748 section 6.1 X25519 vector and RFC 5869 A.1 HKDF-SHA256 vector, run inside workerd
				const hex = (h: string) =>
					Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));
				const toHex = (b: ArrayBuffer) =>
					[...new Uint8Array(b)]
						.map((x) => x.toString(16).padStart(2, "0"))
						.join("");
				const aPriv = hex(
					"77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a",
				);
				const bPub = hex(
					"de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f",
				);
				const jwkD = b64u(aPriv);
				// importKey for jwk needs x too: use RFC alice public key
				const aPub = hex(
					"8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a",
				);
				const k = await crypto.subtle.importKey(
					"jwk",
					{ kty: "OKP", crv: "X25519", d: jwkD, x: b64u(aPub) },
					{ name: "X25519" },
					false,
					["deriveBits"],
				);
				const peer = await crypto.subtle.importKey(
					"raw",
					bPub,
					{ name: "X25519" },
					false,
					[],
				);
				const x = toHex(
					await crypto.subtle.deriveBits(
						{ name: "X25519", public: peer },
						k,
						256,
					),
				);
				const ikm = await crypto.subtle.importKey(
					"raw",
					hex("0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b"),
					"HKDF",
					false,
					["deriveBits"],
				);
				const h = toHex(
					await crypto.subtle.deriveBits(
						{
							name: "HKDF",
							hash: "SHA-256",
							salt: hex("000102030405060708090a0b0c"),
							info: hex("f0f1f2f3f4f5f6f7f8f9"),
						},
						ikm,
						42 * 8,
					),
				);
				return Response.json({
					x25519: x,
					x25519Expected:
						"4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742",
					hkdf: h,
					hkdfExpected:
						"3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865",
				});
			}
			return new Response("not found", { status: 404 });
		} catch (e) {
			return Response.json(
				{ error: String((e as Error).message) },
				{ status: 400 },
			);
		}
	},
};
