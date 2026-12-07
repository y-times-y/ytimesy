// Prints spec.mjs values as shell assignments for host-setup.sh: `eval "$(node print-env.mjs [x86_64|aarch64])"`. The
// architecture is the argument, else YTIMESY_FC_ARCH, else the machine's own.
import { GUEST_NETWORK, HOST_PATHS, detectArch, firecrackerFor, normalizeArch } from "./spec.mjs";

const FIRECRACKER = firecrackerFor(process.argv[2] ? normalizeArch(process.argv[2]) : detectArch());
const quote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;
const values = {
	FC_VERSION: FIRECRACKER.version,
	FC_SHA256: FIRECRACKER.tarballSha256,
	FC_URL: `${FIRECRACKER.release}/${FIRECRACKER.version}/${FIRECRACKER.tarball}`,
	FC_BIN: HOST_PATHS.firecracker,
	JAILER_BIN: HOST_PATHS.jailer,
	FC_ROOT: HOST_PATHS.root,
	FC_KERNEL: HOST_PATHS.kernel,
	FC_IMAGES: HOST_PATHS.images,
	FC_MACHINES: HOST_PATHS.machines,
	GUEST_CIDR: GUEST_NETWORK.cidr,
	METADATA_IP: GUEST_NETWORK.metadata,
	FC_ARCH: FIRECRACKER.arch,
	FC_RELEASE_DIR: FIRECRACKER.releaseDir,
	FC_BIN_FILE: FIRECRACKER.firecrackerFile,
	JAILER_BIN_FILE: FIRECRACKER.jailerFile,
};
for (const [name, value] of Object.entries(values)) console.log(`${name}=${quote(value)}`);
