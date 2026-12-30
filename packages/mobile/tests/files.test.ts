import { describe, expect, it } from "vitest";
import { findFiles, folderEntries } from "@/lib/files";
import { resetsIn } from "@/lib/resets";

const paths = ["README.md", "src/cart.ts", "src/server/routes/orders.ts", "public/logo.png", "a/b/c/deep.ts", "src/file10.ts", "src/file9.ts"];
const names = (folder: string) => folderEntries(paths, folder).map(({ name }) => name);

describe("a thread's files", () => {
	it("lists a folder, folders first, joining folders that only hold one", () => {
		expect(names("")).toEqual(["a/b/c", "public", "src", "README.md"]);
		expect(names("src")).toEqual(["server/routes", "cart.ts", "file9.ts", "file10.ts"]);
		expect(folderEntries(paths, "src")[0]).toEqual({ name: "server/routes", path: "src/server/routes", folder: true });
		expect(names("src/server/routes")).toEqual(["orders.ts"]);
	});
	it("does not take a folder for another that starts the same", () => {
		expect(folderEntries(["src/a.ts", "srcs/b.ts"], "src").map(({ path }) => path)).toEqual(["src/a.ts"]);
	});
	it("finds by any part of the path, a file's own name first", () => {
		expect(findFiles(["server/index.ts", "a/server.ts"], "server").map(({ path }) => path)).toEqual(["a/server.ts", "server/index.ts"]);
		expect(findFiles(paths, "src ORDERS").map(({ path }) => path)).toEqual(["src/server/routes/orders.ts"]);
	});
	it("says when a plan's window starts over", () => {
		expect(resetsIn(null, 0)).toBeNull();
		expect(resetsIn(1_000, 5_000)).toBeNull();
		expect(resetsIn(20 * 60_000, 0)).toBe("in 20 min");
		expect(resetsIn(125 * 60_000, 0)).toBe("in 2 h");
		expect(resetsIn(72 * 3_600_000, 0)).toBe("in 3 days");
	});
});
