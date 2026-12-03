/**
 * A short, human label for the browser that is reading a computer's chats
 * ("Safari on iPhone"), shown in the computer's first-read dialog and its read
 * log. Built from the User-Agent only; it names nothing about the person.
 */
export function viewerLabel(userAgent: string | null | undefined): string {
	const ua = userAgent ?? "";
	const device = /iPhone/.test(ua)
		? "iPhone"
		: /iPad/.test(ua)
			? "iPad"
			: /Android/.test(ua)
				? "Android"
				: /Windows/.test(ua)
					? "Windows"
					: /Macintosh|Mac OS X/.test(ua)
						? "Mac"
						: /Linux|X11/.test(ua)
							? "Linux"
							: "";
	const browser = /Edg\//.test(ua)
		? "Edge"
		: /OPR\/|Opera/.test(ua)
			? "Opera"
			: /Firefox\/|FxiOS/.test(ua)
				? "Firefox"
				: /Chrome\/|CriOS/.test(ua)
					? "Chrome"
					: /Safari\//.test(ua)
						? "Safari"
						: "A browser";
	return device ? `${browser} on ${device}` : browser;
}
