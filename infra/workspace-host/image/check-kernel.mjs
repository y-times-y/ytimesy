// Checks a guest kernel's published .config against KERNEL_REQUIRED. Offline: `assertKernelConfig(text)`.
// Online: `node check-kernel.mjs [kernel-name]` fetches the .config that sits beside the kernel.
import { FIRECRACKER, KERNEL_REQUIRED } from "./spec.mjs";

/** The options of a .config as { CONFIG_X: "y" | "m" | value }; "# CONFIG_X is not set" is absent. */
export function parseKernelConfig(text) {
	const options = new Map();
	for (const line of text.split("\n")) {
		const match = /^(CONFIG_[A-Z0-9_]+)=(.*)$/.exec(line);
		if (match) options.set(match[1], match[2]);
	}
	return options;
}

/** The required options that are not built in (`y`): a module (`m`) is not enough, the guest has no module files. */
export function missingKernelOptions(text, required = KERNEL_REQUIRED) {
	const options = parseKernelConfig(text);
	return Object.keys(required).filter((name) => options.get(name) !== "y");
}

export function assertKernelConfig(text, required = KERNEL_REQUIRED) {
	const missing = missingKernelOptions(text, required);
	if (missing.length)
		throw new Error(`The guest kernel lacks: ${missing.map((name) => `${name} (${required[name]})`).join(", ")}.`);
}

export function kernelConfigUrl(kernel = FIRECRACKER.kernel) {
	return `${FIRECRACKER.kernelBase}/${kernel}.config`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const kernel = process.argv[2] ?? FIRECRACKER.kernel;
	const response = await fetch(kernelConfigUrl(kernel));
	if (!response.ok) throw new Error(`${kernelConfigUrl(kernel)} answered ${response.status}`);
	assertKernelConfig(await response.text());
	console.log(`${kernel}: all ${Object.keys(KERNEL_REQUIRED).length} required options are built in.`);
}
