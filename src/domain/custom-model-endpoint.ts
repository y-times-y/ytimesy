/**
 * Which addresses a person's own model endpoint (Settings > Agents > API keys >
 * Custom endpoint) may have. Our servers call the address someone typed, so it
 * must be a public website and never one of ours. Checked when it is saved and
 * again before every call. A public name that resolves to a private address is
 * refused where the call is made: by our DNS check on Node
 * (server/adapters/model-endpoint.ts), and by Cloudflare for a Worker's fetch
 * (developers.cloudflare.com/workers/runtime-apis/fetch, "Outbound fetch() IP
 * protections"). Redirects are never followed.
 */
export const CUSTOM_ENDPOINT_NOT_HTTPS =
	"Use an address that starts with https://, without a port, a password or a query.";
export const CUSTOM_ENDPOINT_PRIVATE =
	"Cloud chats can't reach your computer. For a local model, start a chat on this computer in the Mac app.";
export const CUSTOM_ENDPOINT_IP = "Use a domain name, not an IP address.";
export const CUSTOM_ENDPOINT_OURS =
	"This address is ytimesy's own. Use your model provider's address.";

const PRIVATE_SUFFIXES = [
	"localhost",
	"local",
	"localdomain",
	"internal",
	"intranet",
	"private",
	"corp",
	"home",
	"lan",
	"arpa",
	"test",
	"invalid",
	"onion",
	"ts.net",
];
/** Hosts we run: the app, its edge and its tunnels, and our Workers' own addresses. */
const isOurs = (host: string) =>
	host === "ytimesy.com" ||
	host.endsWith(".ytimesy.com") ||
	(host.endsWith(".workers.dev") && /(^|[.-])ytimesy-/.test(host));

/** Why this address cannot be a custom endpoint, in words for the person; null when it can. */
export function customEndpointProblem(value: string): string | null {
	let url: URL;
	try {
		url = new URL(value.trim());
	} catch {
		return CUSTOM_ENDPOINT_NOT_HTTPS;
	}
	// The parser has already turned 127.1, 0x7f000001 and 2130706433 into
	// 127.0.0.1 and lowercased the name.
	const host = url.hostname.replace(/\.+$/, "");
	const ip = /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith("[");
	if (
		(!host.includes(".") && !ip) ||
		PRIVATE_SUFFIXES.some(
			(suffix) => host === suffix || host.endsWith(`.${suffix}`),
		) ||
		/^(127|10|0)\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\./.test(
			ip ? host : "",
		) ||
		host === "[::1]"
	)
		return CUSTOM_ENDPOINT_PRIVATE;
	if (ip) return CUSTOM_ENDPOINT_IP;
	if (isOurs(host)) return CUSTOM_ENDPOINT_OURS;
	if (
		url.protocol !== "https:" ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		(url.port && url.port !== "443")
	)
		return CUSTOM_ENDPOINT_NOT_HTTPS;
	return null;
}

/** What a chat asks of a custom endpoint; the proxy sends it nothing else. */
export const CUSTOM_ENDPOINT_PATHS: ReadonlySet<string> = new Set([
	"/chat/completions",
]);
