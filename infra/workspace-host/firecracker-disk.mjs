// Where a Firecracker workspace keeps its files, and what an "image" is on a host that has no registry.
//
//   <dir>/images/base.ext4           the base image every project template starts from
//   <dir>/images/vmlinux             the guest kernel
//   <dir>/templates/<name>.ext4      a named copy of a built workspace
//   <dir>/forks/<id>.ext4            a fork's copy of its parent, taken by commitFork and moved into the fork
//   <dir>/vms/<id>/                  one machine: meta.json, rootfs.ext4, config.json, fc.log
//   <dir>/s/<short>.api|.v           the VMM's API socket and vsock socket (short paths: a unix socket path is
//                                    limited to 108 bytes)
//   <dir>/j/firecracker/fc<short>/root/   the jail, when the jailer is used (rootfs, sockets and kernel inside)
import { createHash } from "node:crypto";
import { join } from "node:path";
import { forkImageName, templateImageName } from "./docker.mjs";
import { BASE_IMAGE_TAG, isWorkspaceId } from "./workspace-common.mjs";

export const MIB = 1024 * 1024;

const TEMPLATE_PREFIX = templateImageName("");
const FORK_PREFIX = forkImageName("");

/** A short, stable name for a workspace id (socket paths and the jailer's id). */
export const shortId = (id) => createHash("sha1").update(id).digest("hex").slice(0, 12);

/** {kind: "base"} | {kind: "template", name} | {kind: "fork", id}, or null for a reference this host cannot start from. */
export function parseImage(image) {
	if (image === undefined || image === BASE_IMAGE_TAG) return { kind: "base" };
	if (typeof image !== "string") return null;
	if (image.startsWith(TEMPLATE_PREFIX)) {
		const name = image.slice(TEMPLATE_PREFIX.length);
		return isWorkspaceId(name) ? { kind: "template", name } : null;
	}
	if (image.startsWith(FORK_PREFIX)) {
		const id = image.slice(FORK_PREFIX.length);
		return isWorkspaceId(id) ? { kind: "fork", id } : null;
	}
	return null;
}

export function imageFile(parsed, { dir }) {
	if (parsed.kind === "base") return join(dir, "images", "base.ext4");
	if (parsed.kind === "template") return join(dir, "templates", `${parsed.name}.ext4`);
	return join(dir, "forks", `${parsed.id}.ext4`);
}

/**
 * Every path a machine uses. `seen` are the paths as the VMM sees them (inside the jail when there is one);
 * the others are the host's. With a jailer the rootfs, sockets and kernel live in the jail's root directory
 * and the machine's record stays outside it.
 */
export function layoutFor(id, { dir, kernelPath, jailer }) {
	const metaDir = join(dir, "vms", id);
	const short = shortId(id);
	const common = { metaDir, meta: join(metaDir, "meta.json"), log: join(metaDir, "fc.log") };
	if (!jailer) {
		const rootfs = join(metaDir, "rootfs.ext4");
		const api = join(dir, "s", `${short}.api`);
		const vsock = join(dir, "s", `${short}.v`);
		const config = join(metaDir, "config.json");
		return { ...common, root: metaDir, rootfs, api, vsock, config, jailId: null, jailDir: null, seen: { kernel: kernelPath, rootfs, vsock, api, config } };
	}
	const jailId = `fc${short}`;
	const jailDir = join(jailer.chrootBase, "firecracker", jailId);
	const root = join(jailDir, "root");
	return {
		...common,
		root,
		rootfs: join(root, "rootfs.ext4"),
		api: join(root, "run", "firecracker.socket"),
		vsock: join(root, "v.sock"),
		config: join(root, "config.json"),
		kernelInJail: join(root, "vmlinux"),
		jailId,
		jailDir,
		seen: { kernel: "/vmlinux", rootfs: "/rootfs.ext4", vsock: "/v.sock", api: "/run/firecracker.socket", config: "/config.json" },
	};
}

/** "1.5GB", "300MB", "512B": the shape `docker image ls` gives a size. */
export function humanSize(bytes) {
	if (bytes >= 1024 * MIB) return `${Number((bytes / (1024 * MIB)).toFixed(1))}GB`;
	if (bytes >= MIB) return `${Math.round(bytes / MIB)}MB`;
	return `${bytes}B`;
}
