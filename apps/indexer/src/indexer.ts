// Follows passport activity into SQLite and serves it.
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { PAGE_SIZE, type Activity, type ActivitySource } from "@arrhessa/core";

export interface IndexedActivity extends Omit<Activity, "id"> {
  /** "contract" for contract events, "api" for calls a paid API says it served. */
  source: string;
  /** True when this never happened on chain. */
  simulated: boolean;
  /** The ME ID of the passport's owner, once its creation has been indexed. */
  ownerDid?: string;
}

export interface Feed {
  events: IndexedActivity[];
  /** Sources that could not be read on the last poll. */
  unreachable: string[];
}

/** Totals over everything indexed, for the landing page. */
export interface Stats {
  passports: number;
  calls: number;
  settled: number;
  strikes: number;
  slashed: number;
}

export interface IndexerOptions {
  /** SQLite file, or ":memory:". */
  file: string;
  sources: Record<string, ActivitySource>;
  simulated: boolean;
}

export function createIndexer({ file, sources, simulated }: IndexerOptions) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (
      source TEXT, id INTEGER, passport TEXT, time INTEGER, data TEXT,
      PRIMARY KEY (source, id)
    );
    CREATE INDEX IF NOT EXISTS by_passport ON events (passport, time);
    CREATE TABLE IF NOT EXISTS cursors (source TEXT PRIMARY KEY, log TEXT, cursor INTEGER);
  `);
  const cursorOf = db.prepare("SELECT log, cursor FROM cursors WHERE source = ?");
  const setCursor = db.prepare("INSERT OR REPLACE INTO cursors VALUES (?, ?, ?)");
  const insert = db.prepare("INSERT OR IGNORE INTO events VALUES (?, ?, ?, ?, ?)");
  const forget = db.prepare("DELETE FROM events WHERE source = ?");
  const latest = db.prepare("SELECT source, data FROM events ORDER BY time DESC, id DESC LIMIT ?");
  const ofPassport = db.prepare(
    "SELECT source, data FROM events WHERE passport = ? ORDER BY time DESC, id DESC LIMIT ?",
  );
  const ownerOf = db.prepare(
    `SELECT json_extract(data, '$.attributes.owner_did') AS did FROM events
     WHERE passport = ? AND json_extract(data, '$.type') = 'created' LIMIT 1`,
  );
  const strikesOn = db.prepare(
    `SELECT source, data FROM events WHERE json_extract(data, '$.type') = 'strike'
     AND json_extract(data, '$.attributes.owner_did') = ? ORDER BY time, id`,
  );
  const countOf = db.prepare(
    `SELECT json_extract(data, '$.type') AS type, COUNT(*) AS n FROM events GROUP BY type`,
  );
  const unreachable = new Set<string>();

  async function follow(name: string, source: ActivitySource) {
    for (;;) {
      const saved = cursorOf.get(name) as { log: string; cursor: number } | undefined;
      let after = saved?.cursor ?? 0;
      let page = await source.read(after);
      if (saved && saved.log !== page.log) {
        forget.run(name);
        after = 0;
        page = await source.read(0);
      }
      for (const { id, ...record } of page.records) {
        insert.run(name, id, record.passportId, record.time, JSON.stringify(record));
        after = id;
      }
      setCursor.run(name, page.log, after);
      if (page.records.length < PAGE_SIZE) return;
    }
  }

  async function poll(): Promise<void> {
    await Promise.all(
      Object.entries(sources).map(([name, source]) =>
        follow(name, source).then(
          () => void unreachable.delete(name),
          () => void unreachable.add(name),
        ),
      ),
    );
  }

  type Row = { source: string; data: string };

  function feed(passport?: string, limit = 50): Feed {
    return read((passport ? ofPassport.all(passport, limit) : latest.all(limit)) as Row[]);
  }

  /** Every strike on one ME ID, oldest first, however long ago. */
  const strikes = (did: string): Feed => read(strikesOn.all(did) as Row[]);

  function read(rows: Row[]): Feed {
    const owners = new Map<string, string | undefined>();
    const owner = (id: string) => {
      if (!owners.has(id)) owners.set(id, (ownerOf.get(id) as { did?: string } | undefined)?.did);
      return owners.get(id);
    };
    return {
      events: rows.map((row) => {
        const record = JSON.parse(row.data) as Omit<Activity, "id">;
        const ownerDid = owner(record.passportId);
        return { ...record, source: row.source, simulated, ...(ownerDid && { ownerDid }) };
      }),
      unreachable: [...unreachable],
    };
  }

  function stats(): Stats {
    const n: Record<string, number> = {};
    for (const row of countOf.all() as { type: string; n: number }[]) n[row.type] = row.n;
    return {
      passports: n["created"] ?? 0,
      calls: n["call"] ?? 0,
      settled: n["settled"] ?? 0,
      strikes: n["strike"] ?? 0,
      slashed: n["slashed"] ?? 0,
    };
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://indexer");
    const found =
      request.method === "GET" && ["/events", "/stats", "/strikes"].includes(url.pathname);
    const limit = Number(url.searchParams.get("limit") ?? 50);
    response.writeHead(found ? 200 : 404, {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
    });
    response.end(
      JSON.stringify(
        found && url.pathname === "/stats"
          ? stats()
          : found && url.pathname === "/strikes"
            ? strikes(url.searchParams.get("did") ?? "")
            : found
              ? feed(
                  url.searchParams.get("passport") ?? undefined,
                  Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : 50,
                )
              : { error: "not found" },
      ),
    );
  });

  /** Polls until stopped, never two polls at once. */
  function start(intervalMs = 2000): () => void {
    let stopped = false;
    let timer: NodeJS.Timeout;
    const tick = async () => {
      await poll();
      if (!stopped) timer = setTimeout(tick, intervalMs);
    };
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }

  return { poll, feed, strikes, stats, server, start, close: () => db.close() };
}
