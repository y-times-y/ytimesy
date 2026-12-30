import { MESSAGE_ATTACHMENT_LIMITS } from "#/domain/message-attachment";

const MB = 1024 * 1024;
const bytesOf = (base64: string) =>
	Math.floor((base64.replace(/=+$/, "").length * 3) / 4);

/** Why the server would refuse these images together, or null. */
export function imagesRefusal(
	images: readonly { readonly base64: string }[],
): string | null {
	const { fileBytes, totalBytes } = MESSAGE_ATTACHMENT_LIMITS;
	const sizes = images.map(({ base64 }) => bytesOf(base64));
	if (sizes.some((size) => size > fileBytes))
		return `An image can be up to ${fileBytes / MB} MB.`;
	return sizes.reduce((sum, size) => sum + size, 0) > totalBytes
		? `A message can carry up to ${totalBytes / MB} MB of images.`
		: null;
}
