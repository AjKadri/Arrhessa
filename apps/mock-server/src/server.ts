// The simulated contract as an HTTP service, until the real one is deployed.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { verifyRequest, type ExecuteRequest } from "@arrhessa/core";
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

/** Reads ME ID from the chain's REST API. Only an active ID counts. */
export function restIdentity(rest: string) {
  return async (address: string): Promise<Identity | null> => {
    const response = await fetch(`${rest}/metaearth/did/did?address=${address}`, {
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await response.json()) as {
      info?: { did: string; status: string; kycLevel: string };
      message?: string;
    };
    if (response.ok && body.info) {
      return body.info.status === "DID_STATUS_ACTIVE"
        ? { did: body.info.did, kycLevel: body.info.kycLevel }
        : null;
    }
    if (body.message?.includes("DID not found")) return null;
    throw new Error(`ME ID lookup failed (${response.status})`);
  };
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

  try {
    const saved = JSON.parse(readFileSync(file, "utf8")) as {
      mock: string;
      nonces: typeof nonces;
      granted: string[];
    };
    mock.restore(saved.mock);
    ({ nonces, granted } = saved);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const save = () => {
    writeFileSync(`${file}.tmp`, JSON.stringify({ mock: mock.snapshot(), nonces, granted }));
    renameSync(`${file}.tmp`, file);
  };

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
      return await mock.as(sender).execute(msg, BigInt(funds ?? "0"));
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
