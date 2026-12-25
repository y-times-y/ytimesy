import type { VmResources } from "freestyle";
import type { TemplateSnapshotPreparation } from "./freestyle/template-snapshot";
export interface RuntimeCommandResult {
	exitCode: number;
	stdout: string;
	stderr: string;
}

export interface WorkspaceProvisionOptions {
	readonly snapshotId?: string;
	readonly maxRunSeconds?: number;
}

export interface WorkspaceRuntime {
	readTextFile?(providerRef: string, path: string): Promise<string | null>;
	findBySlug(slug: string): Promise<string | null>;
	provision(slug: string, options?: WorkspaceProvisionOptions): Promise<string>;
	recover(providerRef: string): Promise<string>;
	exec(
		providerRef: string,
		argv: string[],
		env: Record<string, string>,
		timeoutMs: number,
	): Promise<RuntimeCommandResult>;
	writeTextFile(
		providerRef: string,
		path: string,
		contents: string,
	): Promise<void>;
	snapshot(
		providerRef: string,
		slug: string,
		/** What the template is given first (template-snapshot.ts); best effort. */
		preparation?: TemplateSnapshotPreparation,
	): Promise<string>;
	snapshotExists?(snapshotId: string): Promise<boolean>;
	/** The machine's size, which a snapshot of it starts at. */
	resources?(providerRef: string): Promise<VmResources>;
	pause?(providerRef: string): Promise<void>;
	/** Succeeds when the machine is already gone. */
	delete?(providerRef: string): Promise<void>;
}

export class UnconfiguredWorkspaceRuntime implements WorkspaceRuntime {
	findBySlug() {
		return Promise.resolve(null);
	}
	provision(): Promise<string> {
		return Promise.reject(
			new Error(
				"Freestyle workspace hosting is not wired in this process. Durable records are saved; retry after the workspace host is connected.",
			),
		);
	}
	recover(): Promise<string> {
		return this.provision();
	}
	exec(): Promise<RuntimeCommandResult> {
		return Promise.reject(
			new Error(
				"Freestyle workspace hosting is not wired in this process. Durable records are saved; retry after the workspace host is connected.",
			),
		);
	}
	writeTextFile(): Promise<void> {
		return this.provision().then(() => undefined);
	}
	snapshot(): Promise<string> {
		return Promise.reject(
			new Error(
				"Freestyle workspace hosting is not wired in this process. Durable records are saved; retry after the workspace host is connected.",
			),
		);
	}
}

export class MemoryWorkspaceRuntime implements WorkspaceRuntime {
	readonly machines = new Map<string, string>();
	readonly commands: {
		providerRef: string;
		argv: string[];
		envKeys: string[];
	}[] = [];
	readonly files: { providerRef: string; path: string; bytes: number }[] = [];
	snapshots = new Map<string, string>();
	constructor(private readonly execResult: RuntimeCommandResult = success) {}
	async findBySlug(slug: string) {
		return this.machines.get(slug) ?? null;
	}
	lastProvisionOptions: WorkspaceProvisionOptions | undefined;
	async provision(slug: string, options?: WorkspaceProvisionOptions) {
		this.lastProvisionOptions = options;
		const existing = this.machines.get(slug);
		if (existing) return existing;
		const providerRef = `memory:${slug}`;
		this.machines.set(slug, providerRef);
		return providerRef;
	}
	async recover(providerRef: string) {
		if (![...this.machines.values()].includes(providerRef))
			throw new Error("Workspace machine is missing.");
		return providerRef;
	}
	async exec(
		providerRef: string,
		argv: string[],
		env: Record<string, string> = {},
	) {
		this.commands.push({ providerRef, argv, envKeys: Object.keys(env) });
		return this.execResult;
	}
	async writeTextFile(providerRef: string, path: string, contents: string) {
		this.files.push({ providerRef, path, bytes: contents.length });
	}
	async snapshot(providerRef: string, slug: string) {
		if (![...this.machines.values()].includes(providerRef))
			throw new Error("Workspace machine is missing.");
		const snapshotId = `snap:${slug}`;
		this.snapshots.set(slug, snapshotId);
		return snapshotId;
	}
	readonly paused: string[] = [];
	async pause(providerRef: string) {
		if (![...this.machines.values()].includes(providerRef))
			throw new Error("Workspace machine is missing.");
		this.paused.push(providerRef);
	}
	readonly deleted: string[] = [];
	async delete(providerRef: string) {
		for (const [slug, ref] of this.machines)
			if (ref === providerRef) this.machines.delete(slug);
		this.deleted.push(providerRef);
	}
}

const success: RuntimeCommandResult = {
	exitCode: 0,
	stdout: "",
	stderr: "",
};
