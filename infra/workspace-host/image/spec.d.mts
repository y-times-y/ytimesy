export const FIRECRACKER: { readonly version: string; readonly tarballSha256: string; readonly release: string; readonly kernelBase: string; readonly kernel: string };
export const ARTIFACTS: { readonly bucket: string; readonly prefix: string; readonly region: string; readonly manifestKey: string };
export const HOST_PATHS: Record<"root" | "images" | "machines" | "kernel" | "baseImage" | "firecracker" | "jailer", string>;
export const GUEST_NETWORK: { readonly cidr: string; readonly metadata: string };
export const KERNEL_REQUIRED: Record<string, string>;
export const ROOTFS_REQUIRED: { readonly files: string[]; readonly directories: string[]; readonly passwd: RegExp[] };
export const IMAGE: { readonly baseGiB: number; readonly label: string };
