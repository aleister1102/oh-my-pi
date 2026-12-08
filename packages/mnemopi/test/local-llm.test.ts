import { afterEach, describe, expect, it } from "bun:test";
import type { FetchImpl } from "@oh-my-pi/pi-ai";
import { resetHostLlmBackendForTests, setHostLlmBackend } from "@oh-my-pi/pi-mnemopi/core/llm-backends";
import { callRemoteLlm, llmAvailable, summarizeMemories } from "@oh-my-pi/pi-mnemopi/core/local-llm";
import { withMnemopiRuntimeOptions } from "@oh-my-pi/pi-mnemopi/core/runtime-options";
import { environment } from "./helpers/Umnemopi1";

const REMOTE_ENV = { MNEMOPI_LLM_ENABLED: "true", MNEMOPI_LLM_BASE_URL: "http://remote.test/v1" };
const CHUNKED_HOST_ENV = {
	MNEMOPI_LLM_ENABLED: "true",
	MNEMOPI_LLM_MAX_TOKENS: "128",
	MNEMOPI_HOST_LLM_ENABLED: "true",
	MNEMOPI_HOST_LLM_N_CTX: "512",
	MNEMOPI_SLEEP_PROMPT: undefined,
};
afterEach(resetHostLlmBackendForTests);

describe("local LLM", () => {
	it("sends the configured model and bearer token to the remote endpoint", async () => {
		using _env = environment({ ...REMOTE_ENV, MNEMOPI_LLM_API_KEY: "sk-test", MNEMOPI_LLM_MODEL: "test-model" });
		const fetchMock: FetchImpl = async (url, init) => {
			expect(String(url)).toBe(`${REMOTE_ENV.MNEMOPI_LLM_BASE_URL}/chat/completions`);
			expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-test");
			expect(JSON.parse(String(init?.body))).toMatchObject({ model: "test-model", temperature: 0.2 });
			return Response.json({ choices: [{ message: { content: "Remote summary." } }] });
		};
		expect(llmAvailable()).toBe(true);
		expect(await callRemoteLlm("Test prompt", 0.2, { fetch: fetchMock })).toBe("Remote summary.");
	});

	it("strips leading reasoning from remote sleep summaries but preserves embedded markup", async () => {
		using _env = environment({
			...REMOTE_ENV,
			MNEMOPI_HOST_LLM_ENABLED: "false",
			MNEMOPI_FORCE_LOCAL: "false",
			MNEMOPI_LLM_N_CTX: "2048",
			MNEMOPI_SLEEP_PROMPT: undefined,
		});
		const summary = "The XML tag is <think>keep</think>";
		const content = `<think>private reasoning</think>\n${summary}`;
		const fetchMock: FetchImpl = async () => Response.json({ choices: [{ message: { content } }] });
		expect(await summarizeMemories(["Memory about XML markup"], "", { fetch: fetchMock })).toBe(summary);
	});

	it("does not fall through to remote after selecting an enabled host", async () => {
		using _env = environment({
			...REMOTE_ENV,
			MNEMOPI_HOST_LLM_ENABLED: "true",
			MNEMOPI_HOST_LLM_N_CTX: "32000",
			MNEMOPI_FORCE_LOCAL: "false",
			MNEMOPI_SLEEP_PROMPT: undefined,
		});
		let remoteCalls = 0;
		const fetchMock: FetchImpl = async () => {
			remoteCalls++;
			return Response.json({ choices: [{ message: { content: "Remote summary." } }] });
		};
		for (const result of ["Host summary.", null]) {
			setHostLlmBackend({ complete: () => result });
			expect(await summarizeMemories(["Memory one"], "", { fetch: fetchMock })).toBe(result);
		}
		expect(remoteCalls).toBe(0);
	});

	it.each([
		["chunk fails", ["First summary.", null], "First summary.", null],
		["merge fails", ["First summary.", "Second summary.", null], "First summary.", null],
		["all succeed", ["First summary.", "Second summary.", "Merged summary."], "Merged summary.", "Merged summary."],
	] as const)("requires every chunk and the final merge when %s", async (_scenario, answers, partial, required) => {
		using _env = environment(CHUNKED_HOST_ENV);
		const memories = ["a".repeat(600), "b".repeat(600)];
		let queue: (string | null)[] = [...answers];
		setHostLlmBackend({ complete: () => queue.shift() ?? null });
		expect(await summarizeMemories(memories)).toBe(partial);
		expect(queue).toHaveLength(0);
		queue = [...answers];
		expect(await summarizeMemories(memories, "", { requireAll: true })).toBe(required);
		expect(queue).toHaveLength(0);
	});

	it("does not summarize a subset when one required memory exceeds the prompt budget", async () => {
		using _env = environment(CHUNKED_HOST_ENV);
		let calls = 0;
		setHostLlmBackend({
			complete: () => {
				calls++;
				return "Partial summary.";
			},
		});
		expect(await summarizeMemories(["Short memory", "a".repeat(2000)], "", { requireAll: true })).toBeNull();
		expect(calls).toBe(0);
	});

	it("renders the scoped sleep prompt override ahead of the environment fallback", async () => {
		using _env = environment({
			MNEMOPI_LLM_ENABLED: "true",
			MNEMOPI_LLM_N_CTX: "2048",
			MNEMOPI_SLEEP_PROMPT: "Environment {source} ({memory_count}):\n{memories}",
		});
		const prompts: string[] = [];
		const complete = (prompt: string) => {
			prompts.push(prompt);
			return "Configured summary.";
		};
		const summarize = () => summarizeMemories(["User prefers tea"], "profile");
		expect(await withMnemopiRuntimeOptions({ llm: { complete } }, summarize)).toBe("Configured summary.");
		expect(
			await withMnemopiRuntimeOptions(
				{ llm: { complete, consolidationPrompt: "Scoped {source} ({memory_count}):\n{memories}" } },
				summarize,
			),
		).toBe("Configured summary.");
		expect(prompts).toEqual([
			"Environment profile (1):\n- User prefers tea",
			"Scoped profile (1):\n- User prefers tea",
		]);
	});
});
