import { vmEdgeRouteKind } from "./vm-edge-routes";

/**
 * EC2 previews are served by our own edge, not Freestyle's: the same
 * `ytimesy-pv-<label>-<port>` name (vmEdgeHostname), on the deployment's
 * EC2 preview domain (YTIMESY_EC2_PREVIEW_DOMAIN, a wildcard routed to the
 * web Worker) instead of style.dev.
 */
const FREESTYLE_SUFFIX = ".style.dev";
const PREVIEW_HOST = /^ytimesy-pv-[a-f0-9]{24}-(\d{1,5})$/;
const RULE_PREFIX = "ec2:";

/** A plain lower-case DNS name of at least two labels, or null. */
export function ec2PreviewDomain(value: string | undefined) {
	const domain =
		value
			?.trim()
			.toLowerCase()
			.replace(/^\.+|\.+$/g, "") ?? "";
	return /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)
		? domain
		: null;
}

/** The private-preview name `hostname` (one of vmEdgeHostname's "pv" names) has on `domain`; null for any other kind. */
export function ec2PreviewHostname(hostname: string, domain: string) {
	if (vmEdgeRouteKind(hostname) !== "pv") return null;
	const label = hostname.slice(0, -FREESTYLE_SUFFIX.length);
	return PREVIEW_HOST.test(label) ? `${label}.${domain}` : null;
}

/** The port a request's host previews, when it is an EC2 preview name on `domain`. */
export function ec2PreviewPort(host: string, domain: string) {
	const suffix = `.${domain}`;
	const name = host.toLowerCase();
	if (!name.endsWith(suffix)) return null;
	const port = PREVIEW_HOST.exec(name.slice(0, -suffix.length))?.[1];
	return port === undefined ? null : Number(port);
}

/** The preview grant's route id (vm-edge-auth.ts): Freestyle names its routes by rule; ours are named by host. */
export function ec2PreviewRuleId(host: string) {
	return `${RULE_PREFIX}${host.toLowerCase()}`;
}
