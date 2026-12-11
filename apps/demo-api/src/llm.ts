import Anthropic from "@anthropic-ai/sdk";

export interface LlmResult {
  text: string;
  /** What the call cost, in micro-dollars, never under-estimated. */
  costMicroUsd: number;
}

export interface Llm {
  /** The most one call with this input could cost, in micro-dollars. */
  worstCaseMicroUsd(inputChars: number): number;
  complete(system: string, input: string): Promise<LlmResult>;
}

export class LlmDeclined extends Error {
  override name = "LlmDeclined";
}

const MAX_TOKENS = 4000;
// Dollars per million tokens, which is micro-dollars per token. Deliberately above the
// claude-opus-5-5 list price ($4 / $20) so that a fallback model is still covered.
const INPUT_RATE = 5;
const OUTPUT_RATE = 25;

export function claudeLlm(client = new Anthropic(), model = "claude-opus-5-5"): Llm {
  return {
    // Allows three tokens per input character (rare scripts and symbols take more than one),
    // plus overhead. Doubled for a fallback attempt.
    worstCaseMicroUsd: (chars) => 2 * ((3 * chars + 500) * INPUT_RATE + MAX_TOKENS * OUTPUT_RATE),

    async complete(system, input) {
      const response = await client.beta.messages.create({
        model,
        max_tokens: MAX_TOKENS,
        system,
        messages: [{ role: "user", content: input }],
        output_config: { effort: "low" },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
      if (response.stop_reason !== "end_turn") {
        throw new LlmDeclined(`no complete answer (${response.stop_reason})`);
      }
      const attempts = response.usage.iterations?.length
        ? response.usage.iterations
        : [response.usage];
      return {
        text: response.content.map((b) => (b.type === "text" ? b.text : "")).join(""),
        costMicroUsd: attempts.reduce(
          (sum, u) => sum + u.input_tokens * INPUT_RATE + u.output_tokens * OUTPUT_RATE,
          0,
        ),
      };
    },
  };
}
