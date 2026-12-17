import type { ContractClient } from "@arrhessa/core";
import { arrhessa, type Ledger, type Settler } from "@arrhessa/middleware";
import express, { type ErrorRequestHandler, type Request, type Response } from "express";
import { callLog } from "./calls.ts";
import { LlmDeclined, LlmNotConfigured, type Llm } from "./llm.ts";
import { SpendCapReached, type spendGuard } from "./spend.ts";

export const MAX_INPUT_CHARS = 4000;
/** 0.01 MEC. */
export const PRICE = 1_000_000n;

export interface DemoApiOptions {
  client: ContractClient;
  chainId: string;
  contract: string;
  ledger: Ledger;
  settler: Settler;
  payees: { summarise: string; translate: string };
  llm: Llm;
  spend: ReturnType<typeof spendGuard>;
  calls?: ReturnType<typeof callLog>;
}

class BadInput extends Error {
  readonly status = 400;
  readonly expose = true;
}

function field(req: Request, name: string, max: number): string {
  const value = (req.body as Record<string, unknown> | undefined)?.[name];
  if (typeof value !== "string" || value.trim() === "") throw new BadInput(`${name} is required`);
  if (value.length > max) throw new BadInput(`${name} is over ${max} characters`);
  return value;
}

export function createDemoApi(options: DemoApiOptions) {
  const { llm, spend, payees } = options;
  const calls = options.calls ?? callLog();
  const app = express();

  // Agents may run in a browser, so pages on other origins can call and read the payment headers.
  app.use((req, res, next) => {
    res.set({
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "content-type, x-iou",
      "access-control-expose-headers": "x-iou-accepted, x-iou-released",
    });
    if (req.method === "OPTIONS") res.sendStatus(204);
    else next();
  });

  // The spend cap and any failure answer 4xx or 5xx, so the paywall does not charge for them.
  async function answer(res: Response, system: string, input: string): Promise<void> {
    const settle = spend.reserve(llm.worstCaseMicroUsd(system.length + input.length));
    // If the call throws, the reservation stays: we cannot know what it cost.
    const result = await llm.complete(system, input);
    settle(result.costMicroUsd);
    res.json({ result: result.text });
  }

  // What a passport owner needs to put this API on the allowed list.
  app.get("/apis", (_req, res) => {
    res.json({
      apis: [
        { name: "Summarise", path: "/summarise", payee: payees.summarise, price: PRICE.toString() },
        { name: "Translate", path: "/translate", payee: payees.translate, price: PRICE.toString() },
      ],
    });
  });

  app.get("/calls", (req, res) => {
    res.json(calls.page(Number(req.query["after"] ?? 0) || 0));
  });

  const paid = (path: string, payee: string, handler: (req: Request, res: Response) => unknown) => {
    const paywall = arrhessa({ ...options, price: PRICE, payee, onAccept: calls.add });
    app.post(path, paywall, express.json({ limit: "32kb" }), handler);
  };

  paid("/summarise", payees.summarise, (req, res) =>
    answer(
      res,
      "Summarise the user's text in at most three sentences. Reply with the summary only.",
      field(req, "text", MAX_INPUT_CHARS),
    ),
  );

  paid("/translate", payees.translate, (req, res) => {
    const to = field(req, "to", 40);
    if (!/^[\p{L} ()-]+$/u.test(to)) throw new BadInput("to must be a language name");
    return answer(
      res,
      `Translate the user's text into ${to}. Reply with the translation only.`,
      field(req, "text", MAX_INPUT_CHARS),
    );
  });

  // Express tells an error handler apart by its four arguments.
  const errors: ErrorRequestHandler = (
    error: Error & { status?: number; expose?: boolean },
    _req,
    res,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _next,
  ) => {
    if (error instanceof SpendCapReached) {
      res.status(503).json({ error: "the daily LLM budget is used up; you were not charged" });
    } else if (error instanceof LlmNotConfigured) {
      res.status(503).json({ error: "no model is configured; you were not charged" });
    } else if (error instanceof LlmDeclined) {
      res.status(422).json({ error: "the model gave no answer; you were not charged" });
    } else if (error.expose && error.status && error.status < 500) {
      // Our own and Express's input errors. The model host's errors carry a status too, but their
      // text is about our account, so they fall through to the plain message below.
      res.status(error.status).json({ error: error.message });
    } else {
      console.error(error);
      res.status(502).json({ error: "the model call failed; you were not charged" });
    }
  };
  app.use(errors);
  return app;
}
