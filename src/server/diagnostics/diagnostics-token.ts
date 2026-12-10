/**
 * The per-install token: HMAC-SHA256(secret, installId + ":" + month), sent as
 * "<month>.<mac>". It rotates every month; the Worker accepts this month's and
 * last month's, so an install that has not renewed yet keeps working.
 *
 * It is not a secret of the person: the Worker issues one to any install id on
 * request. What it buys is that a request must come from something that asked
 * for a token first, and that every limit is counted per install.
 */
const encoder = new TextEncoder();

export const monthKey = (ms: number) =>
	new Date(ms).toISOString().slice(0, 7);

function previousMonth(ms: number) {
	const date = new Date(ms);
	return monthKey(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 0));
}

async function mac(secret: string, installId: string, month: string) {
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = await crypto.subtle.sign(
		"HMAC",
		key,
		encoder.encode(`${installId}:${month}`),
	);
	return [...new Uint8Array(signature)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

export async function issueDiagnosticsToken(
	secret: string,
	installId: string,
	now = Date.now(),
) {
	const month = monthKey(now);
	return `${month}.${await mac(secret, installId, month)}`;
}

function sameText(a: string, b: string) {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

export async function verifyDiagnosticsToken(
	secret: string,
	installId: string,
	token: string,
	now = Date.now(),
) {
	const [month, given] = token.split(".");
	if (!month || !given) return false;
	if (month !== monthKey(now) && month !== previousMonth(now)) return false;
	return sameText(await mac(secret, installId, month), given);
}
