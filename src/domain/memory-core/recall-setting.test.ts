import { expect, it } from "vitest";
import { memoryRecallFor, parseMemoryRecall } from "./recall-setting";

it("defaults to embeddings, so nothing changes until a user is switched", () => {
	expect(memoryRecallFor("u1", {})).toBe("embeddings");
	expect(memoryRecallFor("u1", { YTIMESY_MEMORY_RECALL: "nonsense" })).toBe(
		"embeddings",
	);
});

it("takes a user's own mode over the deployment's", () => {
	const env = {
		YTIMESY_MEMORY_RECALL: "keyword",
		YTIMESY_MEMORY_RECALL_USERS: "u1=index, u2=embeddings,u3=bogus",
	};
	expect(memoryRecallFor("u1", env)).toBe("index");
	expect(memoryRecallFor("u2", env)).toBe("embeddings");
	expect(memoryRecallFor("u3", env)).toBe("keyword");
	expect(memoryRecallFor("u9", env)).toBe("keyword");
	expect(parseMemoryRecall("keyword")).toBe("keyword");
	expect(parseMemoryRecall("x")).toBeNull();
});
