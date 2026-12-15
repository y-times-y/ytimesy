import { describe, expect, it } from "vitest";
import { keychainKind } from "./keychain.ts";

describe("keychainKind", () => {
	it("trusts the macOS Keychain and Windows DPAPI", () => {
		for (const platform of ["darwin", "win32"] as const)
			expect(
				keychainKind({ platform, available: true, backend: "not_used" }),
			).toBe("system");
	});
	it("trusts a Linux keyring, whichever one", () => {
		for (const backend of [
			"gnome_libsecret",
			"kwallet5",
			"kwallet6",
			"kwallet",
		])
			expect(
				keychainKind({ platform: "linux", available: true, backend }),
			).toBe("system");
	});
	it("calls Linux without a keyring weak, never system", () => {
		for (const backend of ["basic_text", "unknown", undefined])
			expect(
				keychainKind({
					platform: "linux",
					available: true,
					...(backend ? { backend } : {}),
				}),
			).toBe("weak");
	});
	it("says none when safeStorage is unavailable on any system", () => {
		for (const platform of ["darwin", "win32", "linux"] as const)
			expect(keychainKind({ platform, available: false })).toBe("none");
	});
	it("trusts a keyring-less Linux only for a development run with the mock keychain", () => {
		const base = {
			platform: "linux",
			available: true,
			backend: "basic_text",
		} as const;
		expect(keychainKind({ ...base, devMock: true })).toBe("system");
		expect(keychainKind({ ...base, devMock: false })).toBe("weak");
		expect(
			keychainKind({ platform: "linux", available: false, devMock: true }),
		).toBe("none");
	});
});
