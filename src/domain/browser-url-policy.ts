/**
 * Where the desktop app's built-in browser may go (docs/local-execution.md).
 * The browser view loads arbitrary sites for the user and for the coding
 * agent, so every address is sorted before a request leaves:
 *
 * - allow: public web hosts, and this computer (localhost, 127.0.0.0/8, ::1,
 *   *.localhost) where dev servers run;
 * - ask: a private-network host (10/8, 172.16/12, 192.168/16, 100.64/10,
 *   fc00::/7, bare names, *.local, *.internal, *.lan): the user decides once
 *   per host;
 * - block: link-local (169.254.0.0/16, fe80::/10) and cloud metadata names
 *   and addresses, any scheme but http(s), and credentials in the URL.
 *
 * Pure functions: no DNS here. The caller sorts each resolved address with
 * `classifyAddress` too, so a public name that points inside is caught.
 */

export type HostClass = "public" | "loopback" | "private" | "blocked";

export type UrlVerdict =
	| { readonly verdict: "allow"; readonly url: string; readonly host: string }
	| {
			readonly verdict: "ask";
			readonly url: string;
			readonly host: string;
	  }
	| { readonly verdict: "block"; readonly reason: string };

const METADATA_NAMES = new Set([
	"metadata",
	"metadata.google.internal",
	"metadata.goog",
	"instance-data",
	"instance-data.ec2.internal",
	"metadata.azure.com",
	"metadata.tencentyun.com",
]);
const METADATA_ADDRESSES = new Set([
	"169.254.169.254",
	"169.254.170.2",
	"100.100.100.200",
	"fd00:ec2::254",
]);

function ipv4(value: string): number[] | null {
	const parts = value.split(".");
	if (parts.length !== 4) return null;
	const numbers = parts.map((part) =>
		/^(0|[1-9]\d{0,2})$/.test(part) ? Number(part) : Number.NaN,
	);
	return numbers.every((part) => part >= 0 && part <= 255) ? numbers : null;
}

/** Expands an IPv6 literal to eight 16-bit groups, or null. */
function ipv6(value: string): number[] | null {
	let text = value;
	// An embedded IPv4 tail (::ffff:10.0.0.1).
	const tail = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
	if (tail) {
		const four = ipv4(tail[1] as string);
		if (!four) return null;
		text = `${text.slice(0, -(tail[1] as string).length)}${(
			((four[0] as number) << 8) | (four[1] as number)
		).toString(
			16,
		)}:${(((four[2] as number) << 8) | (four[3] as number)).toString(16)}`;
	}
	const halves = text.split("::");
	if (halves.length > 2) return null;
	const head = halves[0] ? (halves[0] as string).split(":") : [];
	const rest = halves[1] ? (halves[1] as string).split(":") : [];
	const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
	if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
	const groups = [...head, ...Array(fill).fill("0"), ...rest];
	if (groups.length !== 8) return null;
	const numbers = groups.map((group) =>
		/^[0-9a-f]{1,4}$/i.test(group) ? Number.parseInt(group, 16) : Number.NaN,
	);
	return numbers.every((group) => group >= 0) ? numbers : null;
}

/** Sorts one IP address (v4 or v6 literal) by where it points. */
export function classifyAddress(address: string): HostClass {
	const text = address
		.replace(/^\[|\]$/g, "")
		.replace(/%.*$/, "")
		.toLowerCase();
	if (METADATA_ADDRESSES.has(text)) return "blocked";
	const four = ipv4(text);
	if (four) {
		const [a, b] = four as [number, number, number, number];
		if (a === 127) return "loopback";
		if (a === 169 && b === 254) return "blocked";
		if (a === 0) return "blocked";
		if (a === 10) return "private";
		if (a === 172 && b >= 16 && b <= 31) return "private";
		if (a === 192 && b === 168) return "private";
		if (a === 100 && b >= 64 && b <= 127) return "private";
		if (a >= 224) return "blocked";
		return "public";
	}
	const six = text.includes(":") ? ipv6(text) : null;
	if (six) {
		const g = six as number[];
		if (g.slice(0, 7).every((group) => group === 0))
			return g[7] === 1 ? "loopback" : g[7] === 0 ? "blocked" : "blocked";
		// ::ffff:a.b.c.d (mapped) is the IPv4 address.
		if (g.slice(0, 5).every((group) => group === 0) && g[5] === 0xffff)
			return classifyAddress(
				`${(g[6] as number) >> 8}.${(g[6] as number) & 255}.${(g[7] as number) >> 8}.${(g[7] as number) & 255}`,
			);
		if (((g[0] as number) & 0xffc0) === 0xfe80) return "blocked";
		if (((g[0] as number) & 0xfe00) === 0xfc00) return "private";
		if (((g[0] as number) & 0xff00) === 0xff00) return "blocked";
		return "public";
	}
	return "public";
}

/** Sorts a host name or address (without a port). Names are sorted by their text only. */
export function classifyHost(hostname: string): HostClass {
	const host = hostname
		.replace(/^\[|\]$/g, "")
		.toLowerCase()
		.replace(/\.$/, "");
	if (!host) return "blocked";
	if (METADATA_NAMES.has(host)) return "blocked";
	if (host.includes(":") || ipv4(host)) return classifyAddress(host);
	// 0x7f.1, 2130706433 and other numeric spellings are not host names here.
	if (/^[0-9x.]+$/i.test(host)) return "blocked";
	if (host === "localhost" || host.endsWith(".localhost")) return "loopback";
	if (!host.includes(".")) return "private";
	if (/\.(local|internal|lan|home|corp|intranet|home\.arpa)$/.test(host))
		return "private";
	return "public";
}

/** The most restrictive of two classes (blocked over private over loopback over public). */
export function strictest(a: HostClass, b: HostClass): HostClass {
	const order: HostClass[] = ["public", "loopback", "private", "blocked"];
	return order[Math.max(order.indexOf(a), order.indexOf(b))] as HostClass;
}

export const BROWSER_URL_MAX = 2048;

/**
 * Sorts a URL the browser is asked to open. `approved` is the set of private
 * hosts the user already said yes to.
 */
export function browserUrlVerdict(
	value: string,
	approved: ReadonlySet<string> = new Set(),
): UrlVerdict {
	if (typeof value !== "string" || value.length > BROWSER_URL_MAX)
		return { verdict: "block", reason: "That address is not valid." };
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return { verdict: "block", reason: "That address is not valid." };
	}
	if (url.protocol !== "http:" && url.protocol !== "https:")
		return {
			verdict: "block",
			reason: "The browser opens only http and https pages.",
		};
	if (url.username || url.password)
		return {
			verdict: "block",
			reason: "Addresses with a user name or password are not opened.",
		};
	const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
	const kind = classifyHost(host);
	if (kind === "blocked")
		return {
			verdict: "block",
			reason: "That address is on a blocked network (link-local or metadata).",
		};
	if (kind === "private" && !approved.has(host))
		return { verdict: "ask", url: url.href, host };
	return { verdict: "allow", url: url.href, host };
}

/** A URL without credentials, query or fragment: what may be logged or shown to a model as a label. */
export function redactedUrl(value: string): string {
	try {
		const url = new URL(value);
		url.username = "";
		url.password = "";
		url.search = "";
		url.hash = "";
		return url.href;
	} catch {
		return "";
	}
}
