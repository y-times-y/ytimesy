import { isViewableImage } from "#/domain/message-attachment";

type ClipboardLike = {
	readonly items?: ArrayLike<{
		readonly kind: string;
		readonly type: string;
		getAsFile(): File | null;
	}>;
	readonly files?: ArrayLike<File>;
	getData(format: string): string;
};

export type PastedImages =
	| { readonly kind: "none" }
	| { readonly kind: "attach"; readonly files: File[] }
	| { readonly kind: "unsupported"; readonly message: string };

const EXTENSIONS: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/gif": "gif",
	"image/webp": "webp",
};

/**
 * The images on the clipboard, named pasted-image-<time>[-n].<ext>. Text wins:
 * a clipboard with plain text (a cell copied from a sheet carries a picture
 * too) pastes as text, so only an image-only clipboard attaches.
 */
export function pastedImages(
	clipboard: ClipboardLike,
	now: number = Date.now(),
): PastedImages {
	if (clipboard.getData("text/plain")) return { kind: "none" };
	const found: File[] = [];
	for (const item of Array.from(clipboard.items ?? [])) {
		if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
		const file = item.getAsFile();
		if (file) found.push(file);
	}
	// Some browsers expose a copied file only under files.
	if (!found.length)
		for (const file of Array.from(clipboard.files ?? []))
			if (file.type.startsWith("image/")) found.push(file);
	if (!found.length) return { kind: "none" };
	const supported = found.filter((file) => isViewableImage(file.type));
	if (!supported.length)
		return {
			kind: "unsupported",
			message: "Only PNG, JPEG, GIF and WebP images can be attached.",
		};
	return {
		kind: "attach",
		files: supported.map((file, index) => {
			const suffix = supported.length > 1 ? `-${index + 1}` : "";
			return new File(
				[file],
				`pasted-image-${now}${suffix}.${EXTENSIONS[file.type]}`,
				{ type: file.type, lastModified: now },
			);
		}),
	};
}
