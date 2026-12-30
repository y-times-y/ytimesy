import {
	CUSTOM_ENDPOINT_IP,
	CUSTOM_ENDPOINT_NOT_HTTPS,
	CUSTOM_ENDPOINT_OURS,
	CUSTOM_ENDPOINT_PRIVATE,
} from "./custom-model-endpoint";

/** For tests: every road to a custom endpoint must refuse these. */
/** Addresses an attacker, or someone in a hurry, may type, and what each is told. */
export const REFUSED_ENDPOINTS: readonly [string, string][] = [
	["http://localhost:11434/v1", CUSTOM_ENDPOINT_PRIVATE],
	["https://localhost/v1", CUSTOM_ENDPOINT_PRIVATE],
	["https://LOCALHOST./v1", CUSTOM_ENDPOINT_PRIVATE],
	["https://127.0.0.1/v1", CUSTOM_ENDPOINT_PRIVATE],
	["https://127.1/v1", CUSTOM_ENDPOINT_PRIVATE],
	["https://2130706433/v1", CUSTOM_ENDPOINT_PRIVATE],
	["https://0x7f000001/v1", CUSTOM_ENDPOINT_PRIVATE],
	["https://0177.0.0.1/v1", CUSTOM_ENDPOINT_PRIVATE],
	["https://[::1]/v1", CUSTOM_ENDPOINT_PRIVATE],
	["https://169.254.169.254/latest/meta-data", CUSTOM_ENDPOINT_PRIVATE],
	["https://10.0.0.5/v1", CUSTOM_ENDPOINT_PRIVATE],
	["https://192.168.1.20/v1", CUSTOM_ENDPOINT_PRIVATE],
	["https://metadata.google.internal/v1", CUSTOM_ENDPOINT_PRIVATE],
	["https://my-mac.local/v1", CUSTOM_ENDPOINT_PRIVATE],
	["https://box.tail1234.ts.net/v1", CUSTOM_ENDPOINT_PRIVATE],
	["https://gateway/v1", CUSTOM_ENDPOINT_PRIVATE],
	["https://[::ffff:7f00:1]/v1", CUSTOM_ENDPOINT_IP],
	["https://[fd00::1]/v1", CUSTOM_ENDPOINT_IP],
	["https://8.8.8.8/v1", CUSTOM_ENDPOINT_IP],
	["https://ytimesy.com/v1", CUSTOM_ENDPOINT_OURS],
	["https://edge.ytimesy.com/box/v1/model", CUSTOM_ENDPOINT_OURS],
	["https://host-1-ws.ytimesy.com/v1", CUSTOM_ENDPOINT_OURS],
	["https://Origin.YTIMESY.com./v1", CUSTOM_ENDPOINT_OURS],
	[
		"https://ytimesy-edge-executor-production.someone.workers.dev",
		CUSTOM_ENDPOINT_OURS,
	],
	["http://gateway.example.com/v1", CUSTOM_ENDPOINT_NOT_HTTPS],
	["https://user:pw@gateway.example.com/v1", CUSTOM_ENDPOINT_NOT_HTTPS],
	["https://gateway.example.com:8443/v1", CUSTOM_ENDPOINT_NOT_HTTPS],
	["https://gateway.example.com/v1?key=1", CUSTOM_ENDPOINT_NOT_HTTPS],
	["not an address", CUSTOM_ENDPOINT_NOT_HTTPS],
	["", CUSTOM_ENDPOINT_NOT_HTTPS],
];
