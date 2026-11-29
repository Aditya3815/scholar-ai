import { describe, expect, it } from "vitest";
import { workersAiProvider } from "./providers/workersai";
import { installAiGateway, runWorkersAi } from "./workers-ai";

/** Bug B25 (docs/design/untangle.md, section 5): the Workers AI provider read a call's usage twice, and its second read (a stream that came back as one piece) knew only prompt/completion tokens. */

const binding = (answer: unknown, calls: { model: string; body: unknown }[] = []) => ({ run: async (model: string, body: unknown) => (calls.push({ model, body }), answer) }) as unknown as Ai;
const req = { system: "s", user: "u", schema: { type: "object" }, maxTokens: 10 };

describe("the Workers AI provider's usage (bug B25)", () => {
  it("counts input/output tokens the same whether the call was one piece or a stream that came back whole", async () => {
    const answer = { response: '{"ok":true}', usage: { input_tokens: 9, output_tokens: 4, prompt_tokens_details: { cached_tokens: 2 } } };
    const p = workersAiProvider(binding(answer));
    const signal = new AbortController().signal;
    const one = await p.complete("@cf/m", req, signal);
    const whole = await p.stream!("@cf/m", req, signal, {});
    expect(one).toEqual({ text: '{"ok":true}', tokensIn: 9, tokensOut: 4, tokensCached: 2 });
    expect(whole).toEqual(one);
  });

  it("and prompt/completion tokens as before", async () => {
    const answer = { response: "x", usage: { prompt_tokens: 3, completion_tokens: 5 } };
    const p = workersAiProvider(binding(answer));
    const signal = new AbortController().signal;
    expect(await p.complete("@cf/m", req, signal)).toEqual({ text: "x", tokensIn: 3, tokensOut: 5, tokensCached: null });
    expect(await p.stream!("@cf/m", req, signal, {})).toEqual({ text: "x", tokensIn: 3, tokensOut: 5, tokensCached: null });
  });
});

describe("AI Gateway (our own, with nothing kept)", () => {
  const seen = async () => {
    const calls: unknown[][] = [];
    const ai = { run: async (...a: unknown[]) => (calls.push(a), { response: "x" }) } as unknown as Ai;
    await runWorkersAi(ai, "@cf/m", { messages: [] }, { privacy: "private" });
    return calls[0]!;
  };
  it("without an id the binding gets no third argument (direct, as before)", async () => {
    installAiGateway(undefined);
    expect((await seen())[2]).toBeUndefined();
  });
  it("with an id every call carries it with logging and caching off", async () => {
    installAiGateway("sodhsetu");
    expect((await seen())[2]).toEqual({ gateway: { id: "sodhsetu", collectLog: false, skipCache: true } });
    installAiGateway(undefined);
  });
  it("an id that is not an id is ignored, and a body that asks for a gateway is refused", async () => {
    installAiGateway("a b; drop");
    expect((await seen())[2]).toBeUndefined();
    await expect(runWorkersAi({ run: async () => 1 } as unknown as Ai, "@cf/m", { gateway: { id: "x" } }, { privacy: "private" })).rejects.toThrow(/never/);
  });
});
