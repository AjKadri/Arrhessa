import { expect, it } from "vitest";
import { llmFromEnv, LlmNotConfigured } from "../src/index.ts";
import { setup } from "./setup.ts";

it("lists served calls only, and lets a browser page make them", async () => {
  const { post, url, close } = await setup();
  expect((await post("summarise", { text: "" })).status).toBe(400);
  expect((await post("summarise", { text: "hi" })).status).toBe(200);

  const page = await (await fetch(`${url}/calls`)).json();
  expect(page.records).toMatchObject([
    { id: 1, passportId: "1", type: "call", attributes: { seq: "2", amount: "1000000" } },
  ]);
  expect((await (await fetch(`${url}/calls?after=1`)).json()).records).toEqual([]);

  const preflight = await fetch(`${url}/summarise`, { method: "OPTIONS" });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("access-control-allow-headers")).toContain("x-iou");
  expect(preflight.headers.get("access-control-expose-headers")).toContain("x-iou-released");
  await close();
});

it("counts either credential as configured, and refuses without one", async () => {
  expect(llmFromEnv({ ANTHROPIC_API_KEY: "k" }).configured).toBe(true);
  expect(llmFromEnv({ ANTHROPIC_AUTH_TOKEN: "t", ANTHROPIC_API_KEY: "" }).configured).toBe(true);
  const none = llmFromEnv({ ANTHROPIC_API_KEY: "" });
  expect(none.configured).toBe(false);
  await expect(none.complete("s", "i")).rejects.toThrow(LlmNotConfigured);
});
