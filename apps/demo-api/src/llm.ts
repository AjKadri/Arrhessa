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

export class LlmNotConfigured extends Error {
  override name = "LlmNotConfigured";
}

export const DEFAULT_MODEL = "claude-haiku-5-5";

const MAX_TOKENS = 4000;
// Dollars per million tokens, which is micro-dollars per token. Twice the claude-haiku-5-5
// list price for short prompts ($0.10 / $0.50), so spend is never under-counted.
const INPUT_RATE = 0.2;
const OUTPUT_RATE = 1;

export function claudeLlm(client = new Anthropic(), model = DEFAULT_MODEL): Llm {
  return {
    // Allows three tokens per input character (rare scripts and symbols take more than one),
    // plus overhead.
    worstCaseMicroUsd: (chars) =>
      Math.ceil((3 * chars + 500) * INPUT_RATE + MAX_TOKENS * OUTPUT_RATE),

    async complete(system, input) {
      const response = await client.messages.create({
        model,
        max_tokens: MAX_TOKENS,
        system,
        messages: [{ role: "user", content: input }],
        output_config: { effort: "low" },
      });
      if (response.stop_reason !== "end_turn") {
        throw new LlmDeclined(`no complete answer (${response.stop_reason})`);
      }
      const { input_tokens, output_tokens } = response.usage;
      return {
        text: response.content.map((b) => (b.type === "text" ? b.text : "")).join(""),
        costMicroUsd: Math.ceil(input_tokens * INPUT_RATE + output_tokens * OUTPUT_RATE),
      };
    },
  };
}

/**
 * The model the environment asks for. ANTHROPIC_BASE_URL may point at another host that speaks the
 * same API, such as https://openrouter.ai/api. The spend estimate assumes Haiku prices, so revisit
 * the rates above before pointing DEMO_MODEL at a dearer model.
 */
export function llmFromEnv(env: NodeJS.ProcessEnv = process.env): Llm & { configured: boolean } {
  const apiKey = env["ANTHROPIC_API_KEY"] || null;
  const authToken = env["ANTHROPIC_AUTH_TOKEN"] || null;
  if (!apiKey && !authToken) {
    return {
      configured: false,
      worstCaseMicroUsd: () => 0,
      complete: () => Promise.reject(new LlmNotConfigured("no model key is set")),
    };
  }
  // Passed explicitly, so a variable that is set but empty is not sent as a credential.
  const client = new Anthropic({
    apiKey,
    authToken,
    ...(env["ANTHROPIC_BASE_URL"] && { baseURL: env["ANTHROPIC_BASE_URL"] }),
  });
  return { configured: true, ...claudeLlm(client, env["DEMO_MODEL"] || DEFAULT_MODEL) };
}
