import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { claudeLlm, LlmDeclined, SpendCapReached, spendGuard } from "../src/index.ts";
import { setup, stubLlm } from "./setup.ts";

afterEach(() => {
  delete stubLlm.fail;
  vi.restoreAllMocks();
});

describe("a call that is not served is not paid for", () => {
  it.each<[string, number, Error | undefined, number, unknown]>([
    ["input over the limit", 400, undefined, 10_000_000, { text: "a".repeat(4001) }],
    ["the model is out of quota", 502, new Error("429 quota"), 10_000_000, { text: "hi" }],
    ["the model declines", 422, new LlmDeclined("refusal"), 10_000_000, { text: "hi" }],
    ["the daily spend cap is reached", 503, undefined, 99_999, { text: "hi" }],
  ])("%s", async (_name, status, failure, cap, body) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    if (failure) stubLlm.fail = failure;
    const { post, ledger, close } = await setup(stubLlm, cap);
    const response = await post("summarise", body);
    expect(response.status).toBe(status);
    expect(response.headers.get("x-iou-released")).toBe("1");
    expect(ledger.entries()).toEqual([]);
    await close();
  });

  it("does not pass the model host's own error on to the caller", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubLlm.fail = Object.assign(new Error("401 No credits on key sk-or-123"), { status: 401 });
    const { post, close } = await setup();
    const response = await post("summarise", { text: "hi" });
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("sk-or");
    await close();
  });

  it("charges only the next served call after a failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { post, ledger, close } = await setup();
    stubLlm.fail = new Error("down");
    await post("summarise", { text: "hi" });
    delete stubLlm.fail;
    expect((await post("summarise", { text: "hi" })).status).toBe(200);
    expect(ledger.entries()[0]).toMatchObject({ seq: "2", cumulative: "1000000" });
    await close();
  });
});

describe("spend cap", () => {
  it("survives a restart and resets the next day", async () => {
    const folder = await mkdtemp(join(tmpdir(), "arrhessa-"));
    const file = join(folder, "spend.json");
    let time = Date.parse("2026-12-11T10:00:00Z");
    spendGuard(file, 100, () => time).reserve(60)(60);
    expect(() => spendGuard(file, 100, () => time).reserve(60)).toThrow(SpendCapReached);
    time += 86_400_000;
    expect(spendGuard(file, 100, () => time).spent()).toBe(0);
    await rm(folder, { recursive: true });
  });
});

describe("claudeLlm", () => {
  const llm = (stop_reason: string, sent: Request[]) =>
    claudeLlm(
      new Anthropic({
        apiKey: "test-not-a-key",
        fetch: async (url, init) => {
          sent.push(new Request(url as string, init as RequestInit));
          return Response.json({
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "claude-haiku-5-5",
            content: [{ type: "text", text: "short" }],
            stop_reason,
            usage: { input_tokens: 10, output_tokens: 2 },
          });
        },
      }),
    );

  it("sends the request and prices the answer", async () => {
    const sent: Request[] = [];
    const result = await llm("end_turn", sent).complete("be brief", "long text");
    expect(result).toEqual({ text: "short", costMicroUsd: 4 });
    expect(await sent[0]!.json()).toMatchObject({
      model: "claude-haiku-5-5",
      max_tokens: 4000,
      output_config: { effort: "low" },
    });
  });

  it("treats a refusal as no answer", async () => {
    await expect(llm("refusal", []).complete("s", "i")).rejects.toThrow(LlmDeclined);
  });
});
