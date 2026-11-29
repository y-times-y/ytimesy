import { beforeEach, expect, it, vi } from "vitest";
import type {
	PreviewGrantStore,
	PreviewRouteScopes,
} from "../adapters/preview-grants";
import { serveEc2Preview } from "./ec2-preview";
import { PREVIEW_COOKIE, previewLoginUrl } from "./vm-edge-auth";

const DOMAIN = "preview.test";
const VM = "ytimesy-ag-00112233aabbccdd";
const LABEL = "0123456789abcdef01234567";
const HOST = `ytimesy-pv-${LABEL}-3000.${DOMAIN}`;
const RULE = `ec2:${HOST}`;
const SCOPE = { userId: "user-1", projectId: "project-1", sessionId: "chat-1" };
const now = 1_800_000_000_000;

/** In-memory preview_route_grant / preview_login_nonce, with the scope lookup EC2 previews add. */
function memoryStore() {
	const grants = new Map<string, typeof SCOPE & { version: number }>();
	const nonces = new Map<string, { ruleId: string; userId: string }>();
	const store: PreviewGrantStore & PreviewRouteScopes = {
		async grant(input) {
			grants.set(input.ruleId, { ...input, version: 7 });
			return 7;
		},
		async recordNonce(input) {
			nonces.set(input.nonce, input);
		},
		async consumeNonce(input) {
			const nonce = nonces.get(input.nonce);
			nonces.delete(input.nonce);
			return nonce?.ruleId === input.ruleId && nonce.userId === input.userId
				? (grants.get(input.ruleId)?.version ?? null)
				: null;
		},
		async version(ruleId, userId) {
			const grant = grants.get(ruleId);
			return grant?.userId === userId ? grant.version : null;
		},
		async revokeScope() {},
		async scope(ruleId) {
			const grant = grants.get(ruleId);
			return grant
				? {
						userId: grant.userId,
						projectId: grant.projectId,
						sessionId: grant.sessionId,
					}
				: null;
		},
	};
	return store;
}

let store: ReturnType<typeof memoryStore>;
let forwarded: { id: string; port: number; url: string }[];
let machine: { provider: "ec2" | "freestyle"; providerRef: string | null };

beforeEach(() => {
	vi.stubEnv("BETTER_AUTH_SECRET", "r".repeat(40));
	store = memoryStore();
	forwarded = [];
	machine = { provider: "ec2", providerRef: VM };
});

const serve = (url: string, headers: Record<string, string> = {}) =>
	serveEc2Preview(new Request(url, { headers }), {
		domain: DOMAIN,
		store,
		now,
		sessionMachine: async (scope) => {
			expect(scope).toEqual(SCOPE);
			return machine;
		},
		previewHostname: (providerRef, port) =>
			providerRef === VM
				? `ytimesy-pv-${LABEL}-${port}.style.dev`
				: `ytimesy-pv-${"f".repeat(24)}-${port}.style.dev`,
		forward: async (id, port, request) => {
			forwarded.push({ id, port, url: request.url });
			return new Response("from the app", { status: 200 });
		},
	});

/** Signs in through a login link, as the preview button does; returns the cookie header. */
async function signIn() {
	const login = await previewLoginUrl(
		`https://${HOST}`,
		{ ruleId: RULE, ...SCOPE },
		store,
		now,
	);
	const response = await serve(login);
	expect(response?.status).toBe(303);
	expect(response?.headers.get("location")).toBe("/");
	const cookie = response?.headers.get("set-cookie") ?? "";
	expect(cookie).toContain(`${PREVIEW_COOKIE}=`);
	return cookie.split(";")[0] ?? "";
}

it("leaves every other host to the app", async () => {
	expect(await serve("https://app.test/")).toBeNull();
	expect(await serve(`https://ytimesy-pv-${LABEL}-3000.style.dev/`)).toBeNull();
	expect(await serve(`https://ytimesy-desk-${LABEL}.${DOMAIN}/`)).toBeNull();
});

it("signs a browser in with a login link and forwards its requests to the chat's EC2 workspace", async () => {
	const cookie = await signIn();
	const response = await serve(`https://${HOST}/assets/app.js?v=2`, { cookie });
	expect(response?.status).toBe(200);
	expect(await response?.text()).toBe("from the app");
	expect(forwarded).toEqual([
		{ id: VM, port: 3000, url: `https://${HOST}/assets/app.js?v=2` },
	]);
});

it("answers the private-preview page without a valid cookie and never reaches the workspace", async () => {
	expect((await serve(`https://${HOST}/`))?.status).toBe(401);
	expect(
		(
			await serve(`https://${HOST}/`, {
				cookie: `${PREVIEW_COOKIE}=forged.sig`,
			})
		)?.status,
	).toBe(401);
	expect(forwarded).toEqual([]);
});

it("refuses a cookie once the chat's machine is another one, or is no longer on EC2", async () => {
	const cookie = await signIn();
	machine = { provider: "ec2", providerRef: "ytimesy-ag-00112233aabbccdd-r2" };
	expect((await serve(`https://${HOST}/`, { cookie }))?.status).toBe(401);
	machine = { provider: "freestyle", providerRef: VM };
	expect((await serve(`https://${HOST}/`, { cookie }))?.status).toBe(401);
	expect(forwarded).toEqual([]);
});

it("answers 502 when the workspace cannot be reached", async () => {
	const cookie = await signIn();
	const response = await serveEc2Preview(
		new Request(`https://${HOST}/`, { headers: { cookie } }),
		{
			domain: DOMAIN,
			store,
			now,
			sessionMachine: async () => machine,
			previewHostname: (_ref, port) => `ytimesy-pv-${LABEL}-${port}.style.dev`,
			forward: async () => {
				throw new Error("host down");
			},
		},
	);
	expect(response?.status).toBe(502);
});
