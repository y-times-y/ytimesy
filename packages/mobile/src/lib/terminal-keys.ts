const DELETE = "\x7f";

/**
 * What to send when the hidden field goes from one text to another. The
 * keyboard may correct or complete a word already sent, so the difference is
 * sent: as many deletes as it took back, then what is new.
 */
export function typedKeys(before: string, after: string): string {
	const old = [...before];
	const now = [...after];
	let same = 0;
	while (same < old.length && old[same] === now[same]) same += 1;
	return (
		DELETE.repeat(old.length - same) +
		now.slice(same).join("").replace(/\n/g, "\r")
	);
}

/** Ctrl and a key: Ctrl-C is 3. A key without a control code is itself. */
export function withControl(key: string): string {
	const code = key.toUpperCase().charCodeAt(0);
	return key.length === 1 && code >= 0x40 && code <= 0x5f
		? String.fromCharCode(code & 0x1f)
		: key;
}

export function base64Of(bytes: Uint8Array): string {
	let text = "";
	// In parts: a call takes only so many arguments.
	for (let at = 0; at < bytes.length; at += 8_192)
		text += String.fromCharCode(...bytes.subarray(at, at + 8_192));
	return btoa(text);
}
