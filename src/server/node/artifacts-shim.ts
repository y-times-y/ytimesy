import type { ArtifactsNamespace } from "../adapters/memory-repos";
import type { OriginShimClient } from "./do-client";

/**
 * The Memory tab's repo handle, over the edge shim: Cloudflare Artifacts has
 * only a Workers binding, so the origin calls the Worker that holds it
 * (`POST /do/v1/artifacts/<repo name>/<method>`, body = the method's argument
 * object, answer = its result as JSON; `readBlob` answers
 * `{ base64, type } | null`, `delete` and `create` use the id `namespace`).
 */
export function artifactsOverShim(shim: OriginShimClient): ArtifactsNamespace {
	const call = <T>(id: string, method: string, body: unknown = {}) =>
		shim.call<T>({ class: "artifacts", id, method, body });
	return {
		create: (name, opts) => call("namespace", "create", { name, opts }),
		delete: (name) => call("namespace", "delete", { name }),
		async get(name) {
			return {
				info: () => call(name, "info"),
				createToken: (scope, ttl) => call(name, "createToken", { scope, ttl }),
				revokeToken: (tokenOrId) => call(name, "revokeToken", { tokenOrId }),
				log: (opts) => call(name, "log", { opts }),
				readCommit: (hash) => call(name, "readCommit", { hash }),
				readTree: (hash) => call(name, "readTree", { hash }),
				async readBlob(hash) {
					const blob = await call<{ base64: string; type: string } | null>(
						name,
						"readBlob",
						{ hash },
					);
					return blob
						? new Blob([Buffer.from(blob.base64, "base64")], {
								type: blob.type,
							})
						: null;
				},
			};
		},
	};
}
