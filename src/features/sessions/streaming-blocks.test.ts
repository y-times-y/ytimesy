import remend from "remend";
import { parseMarkdownIntoBlocks } from "streamdown";
import { describe, expect, it } from "vitest";
import { createStreamingBlocks } from "./streaming-blocks";

const REPLIES = {
	prose: `I looked at **the cart** and _two_ things stand out.

The total in \`cart.ts\` rounds twice, see [the helper](src/money.ts:12) and https://example.com/a_b.

## What I changed

- One rounding, at the end
- A test for **three** items

  with a second paragraph in the item
- ~~The old helper~~ is gone

1. First
2. Second
   - nested *item*

> A quote
> over two lines

Title
---

| File | Lines |
| --- | ---: |
| \`cart.ts\` | 12 |
| money.ts | **4** |

Done.`,
	code: `Here is the change:

\`\`\`ts
const total = items.reduce((sum, item) => sum + item.price * 2, 0);

const text = \`**not bold** [nor](a link\`;
\`\`\`

And after it, *more* text.

\`\`\`\`md
\`\`\`js
inner
\`\`\`
\`\`\`\`

    indented **code**

Last line with \`code\`.`,
	html: `Before.

<details>
<summary>More</summary>

Inside **bold**.

</details>

After $$x = 1$$ and

$$
y = 2

z = 3
$$

The end.`,
};

const whole = (text: string) => parseMarkdownIntoBlocks(remend(text));

describe("the blocks of a streaming reply", () => {
	for (const [name, reply] of Object.entries(REPLIES))
		it(`are those of the whole reply at every letter: ${name}`, () => {
			const { split: blocks } = createStreamingBlocks();
			const wrong: unknown[] = [];
			for (let end = 1; end <= reply.length; end++) {
				const text = reply.slice(0, end);
				const got = blocks(text);
				const want = whole(text);
				if (JSON.stringify(got) !== JSON.stringify(want))
					wrong.push({ end, got: got.slice(-3), want: want.slice(-3) });
			}
			expect(wrong).toEqual([]);
		});

	it("start over when the text is another one, and keep footnotes whole", () => {
		const { split: blocks } = createStreamingBlocks();
		blocks(REPLIES.prose);
		expect(blocks(REPLIES.code)).toEqual(whole(REPLIES.code));
		const notes = "One[^1].\n\nTwo.\n\nThree.\n\n[^1]: A note.";
		for (let end = 1; end <= notes.length; end++)
			expect(blocks(notes.slice(0, end))).toEqual(whole(notes.slice(0, end)));
	});
});
