import { expect, it } from "vitest";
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
