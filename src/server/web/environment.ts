import type { AuthEmailBinding } from "../adapters/email";
import type { ArtifactsNamespace } from "../adapters/memory-repos";
import type {
	DiagnosticsBucket,
	DiagnosticsDb,
} from "../diagnostics/diagnostics-store";
/** Bindings of the web app's Worker; absent when it runs on the local Node dev server. */
export interface WebWorkerEnvironment {
	HYPERDRIVE: Hyperdrive;
	/** Cloudflare Email Service; sends auth email without an API token. */
	EMAIL?: AuthEmailBinding;
	/** VPC egress that ChatGPT subscription endpoints accept (plain Worker fetches get 403). */
	CODEX_EGRESS: Fetcher;
	/** Per-user memory repos (Cloudflare Artifacts), for the Memory tab. */
	ARTIFACTS?: ArtifactsNamespace;
	/** Crash and error diagnostics (D1 `diagnostics`); absent until its bindings are deployed. */
	DIAGNOSTICS_DB?: DiagnosticsDb;
	/** Minidumps (30 days) and source maps (R2 bucket `diagnostics`). */
	DIAGNOSTICS_BUCKET?: DiagnosticsBucket;
	/** The edge executor Worker, reached directly instead of over its public URL. */
	EXECUTOR: Fetcher;
}
