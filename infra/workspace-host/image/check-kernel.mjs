// Checks a guest kernel's published .config against KERNEL_REQUIRED. Offline: `assertKernelConfig(text)`.
// Online: `node check-kernel.mjs [kernel-name]` fetches the .config that sits beside the kernel.
import { KERNEL_REQUIRED, detectArch, firecrackerFor, kernelRequiredFor } from "./spec.mjs";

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

export function kernelConfigUrl(kernel, arch = "x86_64") {
	const pins = firecrackerFor(arch);
	return `${pins.kernelBase}/${kernel ?? pins.kernel}.config`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	// node check-kernel.mjs [kernel-name] [arch]: the architecture defaults to this machine's (YTIMESY_FC_ARCH overrides).
	const arch = process.argv[3] ? process.argv[3] : detectArch();
	const kernel = process.argv[2] ?? firecrackerFor(arch).kernel;
	const required = kernelRequiredFor(arch);
	const response = await fetch(kernelConfigUrl(kernel, arch));
	if (!response.ok) throw new Error(`${kernelConfigUrl(kernel, arch)} answered ${response.status}`);
	assertKernelConfig(await response.text(), required);
	console.log(`${kernel} (${arch}): all ${Object.keys(required).length} required options are built in.`);
}
