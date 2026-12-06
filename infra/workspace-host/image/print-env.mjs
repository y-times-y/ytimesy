// Prints spec.mjs values as shell assignments for host-setup.sh: `eval "$(node print-env.mjs)"`.
import { FIRECRACKER, GUEST_NETWORK, HOST_PATHS } from "./spec.mjs";

const quote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;
const values = {
	FC_VERSION: FIRECRACKER.version,
	FC_SHA256: FIRECRACKER.tarballSha256,
	FC_URL: `${FIRECRACKER.release}/${FIRECRACKER.version}/firecracker-${FIRECRACKER.version}-x86_64.tgz`,
	FC_BIN: HOST_PATHS.firecracker,
	JAILER_BIN: HOST_PATHS.jailer,
	FC_ROOT: HOST_PATHS.root,
	FC_KERNEL: HOST_PATHS.kernel,
	FC_IMAGES: HOST_PATHS.images,
	FC_MACHINES: HOST_PATHS.machines,
	GUEST_CIDR: GUEST_NETWORK.cidr,
	METADATA_IP: GUEST_NETWORK.metadata,
};
for (const [name, value] of Object.entries(values)) console.log(`${name}=${quote(value)}`);
