import { expect, it } from "vitest";
import { imagesRefusal } from "@/lib/images";

const image = (mb: number) => ({ base64: "A".repeat(Math.ceil((mb * 1024 * 1024 * 4) / 3)) });

it("refuses images the server would", () => {
	expect(imagesRefusal([image(3), image(4)])).toBeNull();
	expect(imagesRefusal([image(11)])).toBe("An image can be up to 10 MB.");
	expect(imagesRefusal([image(9), image(9), image(9)])).toBe("A message can carry up to 20 MB of images.");
});
