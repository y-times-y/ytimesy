import { expect, it } from "vitest";
import { folderKey, sameFolder } from "./folder-key.ts";

it("treats Windows spellings of one folder as one folder", () => {
	expect(sameFolder("C:\\Code\\App", "c:\\code\\app\\", "win32")).toBe(true);
	expect(sameFolder("C:\\Code\\App", "C:/Code/App", "win32")).toBe(true);
	expect(sameFolder("C:\\Code\\App", "D:\\Code\\App", "win32")).toBe(false);
	expect(sameFolder("C:\\Code\\App", "C:\\Code\\App2", "win32")).toBe(false);
});

it("keeps a drive root a root", () => {
	expect(folderKey("C:\\", "win32")).toBe("c:\\");
});

it("compares POSIX paths as they are (case matters there)", () => {
	expect(sameFolder("/home/a/Code", "/home/a/code", "linux")).toBe(false);
	expect(sameFolder("/home/a/Code/", "/home/a/Code", "linux")).toBe(true);
});
