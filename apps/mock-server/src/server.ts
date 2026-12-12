// The simulated contract as an HTTP service, until the real one is deployed.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import {
  PAGE_SIZE,
  verifyRequest,
  type Activity,
  type ContractEvent,
  type ExecuteMsg,
  type ExecuteRequest,
} from "@arrhessa/core";
import { MockContract, type Identity } from "@arrhessa/mock";

export interface MockServerOptions {
  /** State file. A damaged one stops the server instead of starting empty. */
  file: string;
  chainId: string;
  contract: string;
  /** The ME ID of an address, read from the real chain. Null if it has none. */
  identity: (address: string) => Promise<Identity | null>;
  /** Simulated MEC an owner is given, once, for their first passport. */
  grant: bigint;
  clock?: () => number;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  let text = "";
  for await (const chunk of request) {
    text += chunk;
    if (text.length > 64_000) throw new HttpError(413, "request too large");
  }
  const json: unknown = JSON.parse(text);
  if (typeof json !== "object" || json === null) throw new HttpError(400, "expected an object");
  return json as Record<string, unknown>;
}

export function createMockServer(options: MockServerOptions) {
  const { file, chainId, contract, identity, grant } = options;
  const clock = options.clock ?? (() => Math.floor(Date.now() / 1000));
  const mock = new MockContract({ chainId, contract, clock });
  const info = { chain_id: chainId, contract, simulated: true };
  let nonces: Record<string, number> = {};
  let granted: string[] = [];
  let log: string = crypto.randomUUID();
  let records: Activity[] = [];

  try {
    const saved = JSON.parse(readFileSync(file, "utf8")) as {
      mock: string;
      nonces: typeof nonces;
      granted: string[];
      log?: string;
      records?: Activity[];
    };
    mock.restore(saved.mock);
    ({ nonces, granted, log = log, records = records } = saved);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const save = () => {
    writeFileSync(
      `${file}.tmp`,
      JSON.stringify({ mock: mock.snapshot(), nonces, granted, log, records }),
    );
    renameSync(`${file}.tmp`, file);
  };

  function record(passportId: string, type: string, attributes: Record<string, string>) {
    const id = (records.at(-1)?.id ?? 0) + 1;
    records = [...records, { id, time: Date.now(), passportId, type, attributes }].slice(-5000);
  }

  /** Runs a message and logs what it did. */
  async function apply(sender: string, msg: ExecuteMsg, funds: bigint, did?: string) {
    const client = mock.as(sender);
    const revoking =
      "revoke" in msg && (await client.passport(msg.revoke.passport_id)).status === "active";
    const result = await client.execute(msg, funds);
    if ("create_passport" in msg && did) {
      const created = (await client.passportByDid(did)).passports.at(-1)!;
      record(created.passport_id, "created", {
        owner_did: did,
        budget: created.budget_remaining,
        bond: created.bond,
      });
    }
    if ("revoke" in msg && revoking) record(msg.revoke.passport_id, "revoked", {});
    for (const { type, attributes } of result.events as ContractEvent[]) {
      record(attributes.passport_id, type, attributes);
    }
    return result;
  }

  async function execute(body: ExecuteRequest) {
    const { sender, msg, funds, auth } = body;
    if (typeof sender !== "string" || typeof msg !== "object" || msg === null) {
      throw new HttpError(400, "sender and msg are required");
    }
    const open = "settle" in msg || "report_equivocation" in msg;
    if (auth || !open) {
      if (!verifyRequest(info, body)) throw new HttpError(401, "bad wallet signature");
      if (!(auth!.nonce > (nonces[sender] ?? 0))) throw new HttpError(401, "request replayed");
    }

    let found: Identity | null = null;
    if ("create_passport" in msg) {
      try {
        found = await identity(sender);
      } catch {
        throw new HttpError(503, "chain unreachable: could not check the ME ID");
      }
      if (!found) throw new HttpError(400, "this address has no active ME ID");
    }

    // No await from here on, so one message is applied and saved at a time.
    if (auth) {
      // Checked again: another request may have used it while the ME ID was being read.
      if (!(auth.nonce > (nonces[sender] ?? 0))) throw new HttpError(401, "request replayed");
      nonces[sender] = auth.nonce;
    }
    if (found) {
      mock.register(sender, found);
      // Simulated money: nothing leaves the real wallet.
      if (!granted.includes(sender)) {
        mock.fund(sender, grant);
        granted.push(sender);
      }
    }
    try {
      return await apply(sender, msg, BigInt(funds ?? "0"), found?.did);
    } finally {
      save();
    }
  }

  async function query(body: Record<string, unknown>) {
    const client = mock.as("query");
    const q = body as {
      verify?: { passport_id: string; payee: string };
      passport?: { passport_id: string };
      passport_by_did?: { did: string };
    };
    if (q.verify) return client.verify(q.verify.passport_id, q.verify.payee);
    if (q.passport) return client.passport(q.passport.passport_id);
    if (q.passport_by_did) return client.passportByDid(q.passport_by_did.did);
    throw new HttpError(400, "unknown query");
  }

  return createServer((request, response) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, {
        "content-type": "application/json",
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "content-type",
      });
      response.end(JSON.stringify(body));
    };
    void (async () => {
      if (request.method === "OPTIONS") return send(204, undefined);
      if (request.method === "GET" && request.url === "/info") return send(200, info);
      const url = new URL(request.url ?? "/", "http://mock");
      if (request.method === "GET" && url.pathname === "/events") {
        const after = Number(url.searchParams.get("after") ?? 0) || 0;
        const page = records.filter((r) => r.id > after).slice(0, PAGE_SIZE);
        return send(200, { log, records: page });
      }
      if (request.method === "POST" && request.url === "/query") {
        return send(200, await query(await readJson(request)));
      }
      if (request.method === "POST" && request.url === "/execute") {
        const body = (await readJson(request)) as unknown as ExecuteRequest;
        return send(200, await execute(body));
      }
      send(404, { error: "not found" });
    })().catch((error: Error & { status?: number }) => {
      send(error.status ?? 400, { error: error.message });
    });
  });
}
