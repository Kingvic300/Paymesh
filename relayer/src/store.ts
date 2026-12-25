import { type Database, openDatabase, type Row, type Statement, type Value } from "./db";

export type ApiKeyRecord = {
  id: string;
  name: string;
  hash: string;
  sessionPubkey: string;
  ownerPubkey: string;
  createdAt: number;
  revokedAt: number | null;
  /** Used when a request omits max_tokens; null means the relayer default. */
  defaultMaxTokens: number | null;
};

export type ModelUsageRecord = {
  modelId: number;
  promptTokens: bigint;
  completionTokens: bigint;
};

export type UsageRecord = {
  sessionPubkey: string;
  promptTokens: bigint;
  completionTokens: bigint;
  estimatedPromptTokens: bigint;
  requests: number;
  closeRequested: boolean;
  /** Being settled, so it takes no new requests. */
  settling: boolean;
  firstUsageAt: number;
  settledAt: number | null;
  settleSignature: string | null;
  lastError: string | null;
  /** Per-model totals, which is what settlement submits and what pricing uses. */
  models: ModelUsageRecord[];
};

/** One served request, for the activity log. Token counts and charge only, never content. */
export type RequestRecord = {
  id: number;
  sessionPubkey: string;
  keyId: string;
  keyName: string | null;
  modelId: number;
  promptTokens: number;
  completionTokens: number;
  charge: bigint;
  client: string;
  createdAt: number;
};

export type TopUpRecord = {
  id: string;
  /** Klyro's payment request id. */
  requestId: string;
  ownerPubkey: string;
  amount: bigint;
  status: "waiting" | "paid" | "sending" | "delivered" | "closed";
  /** The Solana transfer, stored before it is sent. */
  signature: string | null;
  lastValidBlockHeight: bigint | null;
  createdAt: number;
  deliveredAt: number | null;
  lastError: string | null;
};

function toTopUp(row: Row): TopUpRecord {
  return {
    id: String(row.id),
    requestId: String(row.request_id),
    ownerPubkey: String(row.owner_pubkey),
    amount: BigInt(row.amount as number),
    status: row.status as TopUpRecord["status"],
    signature: row.signature === null ? null : String(row.signature),
    lastValidBlockHeight: row.last_valid_block_height === null ? null : BigInt(row.last_valid_block_height as number),
    createdAt: Number(row.created_at),
    deliveredAt: row.delivered_at === null ? null : Number(row.delivered_at),
    lastError: row.last_error === null ? null : String(row.last_error),
  };
}

function toKey(row: Row): ApiKeyRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    hash: String(row.hash),
    sessionPubkey: String(row.session_pubkey),
    ownerPubkey: String(row.owner_pubkey),
    createdAt: Number(row.created_at),
    revokedAt: row.revoked_at === null ? null : Number(row.revoked_at),
    defaultMaxTokens: row.default_max_tokens === null || row.default_max_tokens === undefined ? null : Number(row.default_max_tokens),
  };
}

function toUsage(row: Row, models: ModelUsageRecord[]): UsageRecord {
  return {
    models,
    sessionPubkey: String(row.session_pubkey),
    promptTokens: BigInt(row.prompt_tokens as number),
    completionTokens: BigInt(row.completion_tokens as number),
    estimatedPromptTokens: BigInt(row.estimated_prompt_tokens as number),
    requests: Number(row.requests),
    closeRequested: Boolean(row.close_requested),
    settling: Boolean(row.settling),
    firstUsageAt: Number(row.first_usage_at),
    settledAt: row.settled_at === null ? null : Number(row.settled_at),
    settleSignature: row.settle_signature === null ? null : String(row.settle_signature),
    lastError: row.last_error === null ? null : String(row.last_error),
  };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE,
  session_pubkey TEXT NOT NULL,
  owner_pubkey TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  default_max_tokens INTEGER
);
CREATE INDEX IF NOT EXISTS api_keys_owner ON api_keys (owner_pubkey);
CREATE TABLE IF NOT EXISTS usage (
  session_pubkey TEXT PRIMARY KEY,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_prompt_tokens INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0,
  close_requested INTEGER NOT NULL DEFAULT 0,
  first_usage_at INTEGER NOT NULL,
  settled_at INTEGER,
  settle_signature TEXT,
  last_error TEXT,
  settling INTEGER NOT NULL DEFAULT 0,
  claimed_until INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS usage_models (
  session_pubkey TEXT NOT NULL,
  model_id INTEGER NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_pubkey, model_id)
);
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_pubkey TEXT NOT NULL,
  key_id TEXT NOT NULL,
  model_id INTEGER NOT NULL,
  prompt_tokens INTEGER NOT NULL,
  completion_tokens INTEGER NOT NULL,
  charge INTEGER NOT NULL,
  client TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS requests_session ON requests (session_pubkey, id);
CREATE TABLE IF NOT EXISTS topups (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  owner_pubkey TEXT NOT NULL,
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',
  signature TEXT,
  last_valid_block_height INTEGER,
  created_at INTEGER NOT NULL,
  delivered_at INTEGER,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS topups_owner ON topups (owner_pubkey, created_at);
CREATE INDEX IF NOT EXISTS requests_key ON requests (key_id, created_at);
CREATE TABLE IF NOT EXISTS holds (
  id TEXT PRIMARY KEY,
  session_pubkey TEXT NOT NULL,
  owner_pubkey TEXT NOT NULL,
  amount INTEGER NOT NULL,
  chat INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS holds_session ON holds (session_pubkey);
CREATE INDEX IF NOT EXISTS holds_owner ON holds (owner_pubkey);
CREATE TABLE IF NOT EXISTS rate_windows (
  key TEXT PRIMARY KEY,
  start INTEGER NOT NULL,
  count INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS leases (
  name TEXT PRIMARY KEY,
  until INTEGER NOT NULL
);
`;

/** Columns added since the first release, for databases made before them. */
const ADDED: [table: string, column: string, type: string][] = [
  ["api_keys", "default_max_tokens", "INTEGER"],
  ["usage", "settling", "INTEGER NOT NULL DEFAULT 0"],
  ["usage", "claimed_until", "INTEGER NOT NULL DEFAULT 0"],
];

/** Money set aside for one reply while it is written. */
export type Hold = {
  id: string;
  sessionPubkey: string;
  ownerPubkey: string;
  amount: bigint;
  /** Sent from the dashboard's chat, which has a daily limit. */
  chat: boolean;
  /** A process that died cannot release its hold, so every hold lapses. */
  expiresAt: number;
};

/** What must still be true when a hold is placed. */
export type HoldTerms = {
  now: number;
  /** Requests recorded on the session when its remaining money was worked out. */
  requests: number;
  /** The most all holds on the session may add up to, this one included. */
  room: bigint;
  chat?: { since: number; messages: number | null; pictures: number | null; drawing: readonly number[] };
};

export type Served = Omit<RequestRecord, "id" | "keyName"> & { estimatedPromptTokens: number };

const marks = (values: readonly unknown[]) => values.map(() => "?").join(", ") || "NULL";

// Usage is written before the response finishes, so a crash cannot lose billable tokens.
// Several relayer processes may share one database, so anything that guards money is a single statement or batch.
export class Store {
  private constructor(private readonly db: Database) {}

  static async open(path: string, authToken?: string): Promise<Store> {
    return Store.on(await openDatabase(path, authToken));
  }

  static async on(db: Database): Promise<Store> {
    await db.batch(SCHEMA.split(";").map((sql) => sql.trim()).filter(Boolean).map((sql) => ({ sql })));
    const columns = await db.batch(ADDED.map(([table]) => ({ sql: `SELECT name FROM pragma_table_info('${table}')` })));
    for (const [i, [table, column, type]] of ADDED.entries()) {
      if (columns[i]!.rows.some((row) => row.name === column)) continue;
      await db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).catch(async (error: unknown) => {
        // Another process starting at the same time may have added it first.
        const { rows } = await db.run(`SELECT name FROM pragma_table_info('${table}')`);
        if (!rows.some((row) => row.name === column)) throw error;
      });
    }
    return new Store(db);
  }

  private async all(sql: string, ...args: Value[]): Promise<Row[]> {
    return (await this.db.run(sql, ...args)).rows;
  }

  private async changed(sql: string, ...args: Value[]): Promise<boolean> {
    return (await this.db.run(sql, ...args)).changes > 0;
  }

  async insertKey(key: ApiKeyRecord): Promise<void> {
    await this.db.run(
      `INSERT INTO api_keys (id, name, hash, session_pubkey, owner_pubkey, created_at, revoked_at, default_max_tokens)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
      key.id, key.name, key.hash, key.sessionPubkey, key.ownerPubkey, key.createdAt, key.defaultMaxTokens,
    );
  }

  setDefaultMaxTokens(id: string, owner: string, maxTokens: number | null): Promise<boolean> {
    return this.changed("UPDATE api_keys SET default_max_tokens = ? WHERE id = ? AND owner_pubkey = ? AND revoked_at IS NULL", maxTokens, id, owner);
  }

  async findKeyByHash(hash: string): Promise<ApiKeyRecord | null> {
    const [row] = await this.all("SELECT * FROM api_keys WHERE hash = ?", hash);
    return row ? toKey(row) : null;
  }

  async listKeys(owner: string): Promise<ApiKeyRecord[]> {
    return (await this.all("SELECT * FROM api_keys WHERE owner_pubkey = ? ORDER BY created_at", owner)).map(toKey);
  }

  /** Sessions this wallet has created keys for, newest first. */
  async sessionsForOwner(owner: string): Promise<string[]> {
    const rows = await this.all(
      "SELECT session_pubkey, MAX(created_at) AS latest FROM api_keys WHERE owner_pubkey = ? GROUP BY session_pubkey ORDER BY latest DESC",
      owner,
    );
    return rows.map((row) => String(row.session_pubkey));
  }

  revokeKey(id: string, owner: string, now: number): Promise<boolean> {
    return this.changed("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND owner_pubkey = ? AND revoked_at IS NULL", now, id, owner);
  }

  /** Counts a request against each key's one-minute window. Returns the seconds to wait when one is full. */
  async countRequest(keys: string[], limit: number, now: number, windowSecs: number): Promise<number | null> {
    const results = await this.db.batch(
      keys.map((key, i) => ({
        // A key already past its limit in this batch stops the ones after it from being counted.
        sql: `INSERT INTO rate_windows (key, start, count)
              SELECT ?, ?, 1 WHERE NOT EXISTS (SELECT 1 FROM rate_windows WHERE key IN (${marks(keys.slice(0, i))}) AND count > ?)
              ON CONFLICT (key) DO UPDATE SET
                count = CASE WHEN excluded.start - start >= ? THEN 1 ELSE count + 1 END,
                start = CASE WHEN excluded.start - start >= ? THEN excluded.start ELSE start END
              RETURNING start, count`,
        args: [key, now, ...keys.slice(0, i), limit, windowSecs, windowSecs],
      })),
    );
    const full = results.flatMap(({ rows }) => rows).find((row) => Number(row.count) > limit);
    return full ? windowSecs - (now - Number(full.start)) : null;
  }

  /** True for the one process that gets to do a job until the lease runs out. */
  async lease(name: string, secs: number, now: number): Promise<boolean> {
    return this.changed(
      "INSERT INTO leases (name, until) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET until = excluded.until WHERE until <= ?",
      name, now + secs, now,
    );
  }

  /** A session's usage and the money set aside on it, read together. */
  async account(session: string, now: number): Promise<{ usage: UsageRecord | null; held: bigint }> {
    const [usage, models, held] = await this.db.batch([
      { sql: "SELECT * FROM usage WHERE session_pubkey = ?", args: [session] },
      { sql: "SELECT * FROM usage_models WHERE session_pubkey = ? ORDER BY model_id", args: [session] },
      { sql: "SELECT COALESCE(SUM(amount), 0) AS held FROM holds WHERE session_pubkey = ? AND expires_at > ?", args: [session, now] },
    ]);
    const row = usage!.rows[0];
    return { usage: row ? toUsage(row, models!.rows.map(toModelUsage)) : null, held: BigInt(held!.rows[0]!.held as number) };
  }

  async getUsage(session: string): Promise<UsageRecord | null> {
    return (await this.account(session, 0)).usage;
  }

  /** Sets money aside if the terms still hold; false means something changed and they must be worked out again. */
  async placeHold(hold: Hold, terms: HoldTerms): Promise<boolean> {
    const { now, requests, room, chat } = terms;
    const conditions = [
      "(SELECT COALESCE(SUM(amount), 0) FROM holds WHERE session_pubkey = ? AND expires_at > ?) + ? <= ?",
      "COALESCE((SELECT requests FROM usage WHERE session_pubkey = ?), 0) = ?",
      "NOT EXISTS (SELECT 1 FROM usage WHERE session_pubkey = ? AND (settling = 1 OR settled_at IS NOT NULL))",
    ];
    const args: Value[] = [hold.sessionPubkey, now, hold.amount, room, hold.sessionPubkey, requests, hold.sessionPubkey];
    if (chat) {
      const writing = "(SELECT COUNT(*) FROM holds WHERE owner_pubkey = ? AND chat = 1 AND expires_at > ?)";
      const sent = `(SELECT COUNT(*) FROM requests JOIN api_keys ON api_keys.id = requests.key_id
                     WHERE api_keys.owner_pubkey = ? AND requests.client = 'playground' AND requests.created_at > ?`;
      if (chat.messages !== null) {
        conditions.push(`${writing} + ${sent}) < ?`);
        args.push(hold.ownerPubkey, now, hold.ownerPubkey, chat.since, chat.messages);
      }
      if (chat.pictures !== null) {
        conditions.push(`${writing} + ${sent} AND requests.model_id IN (${marks(chat.drawing)})) < ?`);
        args.push(hold.ownerPubkey, now, hold.ownerPubkey, chat.since, ...chat.drawing, chat.pictures);
      }
    }
    return this.changed(
      `INSERT INTO holds (id, session_pubkey, owner_pubkey, amount, chat, expires_at)
       SELECT ?, ?, ?, ?, ?, ? WHERE ${conditions.join(" AND ")}`,
      hold.id, hold.sessionPubkey, hold.ownerPubkey, hold.amount, hold.chat ? 1 : 0, hold.expiresAt, ...args,
    );
  }

  /** Drops what has lapsed: holds of processes that died, and old rate windows. */
  async sweep(now: number, windowSecs: number): Promise<void> {
    await this.db.batch([
      { sql: "DELETE FROM holds WHERE expires_at <= ?", args: [now] },
      { sql: "DELETE FROM rate_windows WHERE start <= ?", args: [now - windowSecs] },
    ]);
  }

  async releaseHold(id: string): Promise<void> {
    await this.db.run("DELETE FROM holds WHERE id = ?", id);
  }

  /** Replaces a hold with what the reply really used, in one step, so neither the cap nor the chat limit has a gap. */
  async finishRequest(holdId: string, served: Served): Promise<void> {
    await this.db.batch([
      ...usageStatements(served.sessionPubkey, served.modelId, served.promptTokens, served.completionTokens, served.estimatedPromptTokens, served.createdAt),
      {
        sql: `INSERT INTO requests (session_pubkey, key_id, model_id, prompt_tokens, completion_tokens, charge, client, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [served.sessionPubkey, served.keyId, served.modelId, served.promptTokens, served.completionTokens, served.charge, served.client, served.createdAt],
      },
      { sql: "DELETE FROM holds WHERE id = ?", args: [holdId] },
    ]);
  }

  async addUsage(session: string, modelId: number, prompt: number, completion: number, estimatedPrompt: number, now: number): Promise<void> {
    await this.db.batch(usageStatements(session, modelId, prompt, completion, estimatedPrompt, now));
  }

  /** What one wallet sent from the dashboard's chat since a moment, across all its sessions and keys. */
  async chatSince(owner: string, since: number, now: number, drawing: readonly number[]): Promise<{ messages: number; pictures: number; oldest: number | null; oldestPicture: number | null; writing: number }> {
    const draws = `requests.model_id IN (${marks(drawing)})`;
    const [sent, writing] = await this.db.batch([
      {
        sql: `SELECT COUNT(*) AS messages, MIN(requests.created_at) AS oldest,
                COUNT(CASE WHEN ${draws} THEN 1 END) AS pictures, MIN(CASE WHEN ${draws} THEN requests.created_at END) AS oldest_picture
              FROM requests JOIN api_keys ON api_keys.id = requests.key_id
              WHERE api_keys.owner_pubkey = ? AND requests.client = 'playground' AND requests.created_at > ?`,
        args: [...drawing, ...drawing, owner, since],
      },
      { sql: "SELECT COUNT(*) AS writing FROM holds WHERE owner_pubkey = ? AND chat = 1 AND expires_at > ?", args: [owner, now] },
    ]);
    const row = sent!.rows[0]!;
    const time = (value: unknown) => (value === null ? null : Number(value));
    return {
      messages: Number(row.messages),
      pictures: Number(row.pictures),
      oldest: time(row.oldest),
      oldestPicture: time(row.oldest_picture),
      writing: Number(writing!.rows[0]!.writing),
    };
  }

  /** Newest first. */
  async requestsFor(session: string, limit: number): Promise<RequestRecord[]> {
    const rows = await this.all(
      `SELECT requests.*, api_keys.name AS key_name FROM requests LEFT JOIN api_keys ON api_keys.id = requests.key_id
       WHERE requests.session_pubkey = ? ORDER BY requests.id DESC LIMIT ?`,
      session, limit,
    );
    return rows.map((row) => ({
      id: Number(row.id),
      sessionPubkey: String(row.session_pubkey),
      keyId: String(row.key_id),
      keyName: row.key_name === null ? null : String(row.key_name),
      modelId: Number(row.model_id),
      promptTokens: Number(row.prompt_tokens),
      completionTokens: Number(row.completion_tokens),
      charge: BigInt(row.charge as number),
      client: String(row.client),
      createdAt: Number(row.created_at),
    }));
  }

  async requestClose(session: string, now: number): Promise<void> {
    await this.db.run(
      `INSERT INTO usage (session_pubkey, close_requested, first_usage_at) VALUES (?, 1, ?)
       ON CONFLICT (session_pubkey) DO UPDATE SET close_requested = 1`,
      session, now,
    );
  }

  async unsettled(): Promise<UsageRecord[]> {
    const [usage, models] = await this.db.batch([
      { sql: "SELECT * FROM usage WHERE settled_at IS NULL" },
      { sql: "SELECT * FROM usage_models WHERE session_pubkey IN (SELECT session_pubkey FROM usage WHERE settled_at IS NULL) ORDER BY model_id" },
    ]);
    return usage!.rows.map((row) => toUsage(row, models!.rows.filter((line) => line.session_pubkey === row.session_pubkey).map(toModelUsage)));
  }

  /** Stops new requests on a session and gives it to one worker until the claim lapses. False if another has it. */
  claimSettle(session: string, now: number, until: number): Promise<boolean> {
    return this.changed(
      "UPDATE usage SET settling = 1, claimed_until = ? WHERE session_pubkey = ? AND settled_at IS NULL AND claimed_until <= ?",
      until, session, now,
    );
  }

  /** Gives a claim back. The session takes requests again unless it is only waiting for replies in progress. */
  async releaseSettle(session: string, until: number, waiting = false): Promise<void> {
    await this.db.run("UPDATE usage SET settling = ?, claimed_until = 0 WHERE session_pubkey = ? AND claimed_until = ?", waiting ? 1 : 0, session, until);
  }

  async markSettled(session: string, signature: string, now: number): Promise<void> {
    await this.db.run("UPDATE usage SET settled_at = ?, settle_signature = ?, last_error = NULL WHERE session_pubkey = ?", now, signature, session);
  }

  /** Usage that can no longer be billed, e.g. the session expired or was reclaimed first. False while a worker is settling it. */
  markUnbillable(session: string, reason: string, now: number): Promise<boolean> {
    return this.changed(
      "UPDATE usage SET settled_at = ?, settle_signature = NULL, last_error = ? WHERE session_pubkey = ? AND settled_at IS NULL AND claimed_until <= ?",
      now, reason, session, now,
    );
  }

  async recordSettleError(session: string, error: string): Promise<void> {
    await this.db.run("UPDATE usage SET last_error = ? WHERE session_pubkey = ?", error, session);
  }

  async insertTopUp(topUp: Pick<TopUpRecord, "id" | "requestId" | "ownerPubkey" | "amount" | "createdAt">): Promise<void> {
    await this.db.run(
      "INSERT INTO topups (id, request_id, owner_pubkey, amount, created_at) VALUES (?, ?, ?, ?, ?)",
      topUp.id, topUp.requestId, topUp.ownerPubkey, topUp.amount, topUp.createdAt,
    );
  }

  async getTopUp(id: string): Promise<TopUpRecord | null> {
    const [row] = await this.all("SELECT * FROM topups WHERE id = ?", id);
    return row ? toTopUp(row) : null;
  }

  /** Newest first. */
  async topUpsFor(owner: string): Promise<TopUpRecord[]> {
    return (await this.all("SELECT * FROM topups WHERE owner_pubkey = ? ORDER BY created_at DESC LIMIT 50", owner)).map(toTopUp);
  }

  async unfinishedTopUps(): Promise<TopUpRecord[]> {
    return (await this.all("SELECT * FROM topups WHERE status IN ('waiting', 'paid', 'sending') ORDER BY created_at")).map(toTopUp);
  }

  // Each move names the state it leaves, and the transfer it is about, so a stale caller changes nothing.
  async markTopUpPaid(id: string): Promise<void> {
    await this.db.run("UPDATE topups SET status = 'paid', last_error = NULL WHERE id = ? AND status = 'waiting'", id);
  }

  async markTopUpSending(id: string, signature: string, lastValidBlockHeight: bigint): Promise<void> {
    const moved = await this.changed(
      "UPDATE topups SET status = 'sending', signature = ?, last_valid_block_height = ? WHERE id = ? AND status = 'paid'",
      signature, lastValidBlockHeight, id,
    );
    if (!moved) throw new Error("top-up is not ready to send");
  }

  async retryTopUp(id: string, signature: string, reason: string): Promise<void> {
    await this.db.run(
      "UPDATE topups SET status = 'paid', signature = NULL, last_valid_block_height = NULL, last_error = ? WHERE id = ? AND status = 'sending' AND signature = ?",
      reason, id, signature,
    );
  }

  async markTopUpDelivered(id: string, signature: string, now: number): Promise<void> {
    await this.db.run(
      "UPDATE topups SET status = 'delivered', delivered_at = ?, last_error = NULL WHERE id = ? AND status = 'sending' AND signature = ?",
      now, id, signature,
    );
  }

  async closeTopUp(id: string, reason: string): Promise<void> {
    await this.db.run("UPDATE topups SET status = 'closed', last_error = ? WHERE id = ? AND status = 'waiting'", reason, id);
  }

  async setTopUpError(id: string, reason: string): Promise<void> {
    await this.db.run("UPDATE topups SET last_error = ? WHERE id = ?", reason, id);
  }

  close(): void {
    this.db.close();
  }
}

function toModelUsage(row: Row): ModelUsageRecord {
  return {
    modelId: Number(row.model_id),
    promptTokens: BigInt(row.prompt_tokens as number),
    completionTokens: BigInt(row.completion_tokens as number),
  };
}

// The two tables change together so a crash cannot leave them disagreeing.
function usageStatements(session: string, modelId: number, prompt: number, completion: number, estimatedPrompt: number, now: number): Statement[] {
  return [
    {
      sql: `INSERT INTO usage_models (session_pubkey, model_id, prompt_tokens, completion_tokens) VALUES (?, ?, ?, ?)
            ON CONFLICT (session_pubkey, model_id) DO UPDATE SET
              prompt_tokens = prompt_tokens + excluded.prompt_tokens,
              completion_tokens = completion_tokens + excluded.completion_tokens`,
      args: [session, modelId, prompt, completion],
    },
    {
      sql: `INSERT INTO usage (session_pubkey, prompt_tokens, completion_tokens, estimated_prompt_tokens, requests, first_usage_at)
            VALUES (?, ?, ?, ?, 1, ?)
            ON CONFLICT (session_pubkey) DO UPDATE SET
              prompt_tokens = prompt_tokens + excluded.prompt_tokens,
              completion_tokens = completion_tokens + excluded.completion_tokens,
              estimated_prompt_tokens = estimated_prompt_tokens + excluded.estimated_prompt_tokens,
              requests = requests + 1`,
      args: [session, prompt, completion, estimatedPrompt, now],
    },
  ];
}
