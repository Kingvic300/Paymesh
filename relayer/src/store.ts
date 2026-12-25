import { DatabaseSync } from "node:sqlite";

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

type Row = Record<string, unknown>;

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
    firstUsageAt: Number(row.first_usage_at),
    settledAt: row.settled_at === null ? null : Number(row.settled_at),
    settleSignature: row.settle_signature === null ? null : String(row.settle_signature),
    lastError: row.last_error === null ? null : String(row.last_error),
  };
}

// Usage is written before the response finishes, so a crash cannot lose billable tokens.
export class Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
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
        last_error TEXT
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
    `);
    this.migrate();
  }

  private migrate(): void {
    const columns = (this.db.prepare("PRAGMA table_info(api_keys)").all() as Row[]).map((row) => String(row.name));
    if (!columns.includes("default_max_tokens")) {
      this.db.exec("ALTER TABLE api_keys ADD COLUMN default_max_tokens INTEGER");
    }
  }

  insertKey(key: ApiKeyRecord): void {
    this.db
      .prepare(
        `INSERT INTO api_keys (id, name, hash, session_pubkey, owner_pubkey, created_at, revoked_at, default_max_tokens)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(key.id, key.name, key.hash, key.sessionPubkey, key.ownerPubkey, key.createdAt, key.defaultMaxTokens);
  }

  setDefaultMaxTokens(id: string, owner: string, maxTokens: number | null): boolean {
    const result = this.db
      .prepare("UPDATE api_keys SET default_max_tokens = ? WHERE id = ? AND owner_pubkey = ? AND revoked_at IS NULL")
      .run(maxTokens, id, owner);
    return Number(result.changes) > 0;
  }

  findKeyByHash(hash: string): ApiKeyRecord | null {
    const row = this.db.prepare("SELECT * FROM api_keys WHERE hash = ?").get(hash) as Row | undefined;
    return row ? toKey(row) : null;
  }

  listKeys(owner: string): ApiKeyRecord[] {
    return (this.db
      .prepare("SELECT * FROM api_keys WHERE owner_pubkey = ? ORDER BY created_at")
      .all(owner) as Row[]).map(toKey);
  }

  /** Sessions this wallet has created keys for, newest first. */
  sessionsForOwner(owner: string): string[] {
    return (this.db
      .prepare(
        "SELECT session_pubkey, MAX(created_at) AS latest FROM api_keys WHERE owner_pubkey = ? GROUP BY session_pubkey ORDER BY latest DESC",
      )
      .all(owner) as Row[]).map((row) => String(row.session_pubkey));
  }

  revokeKey(id: string, owner: string, now: number): boolean {
    const result = this.db
      .prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND owner_pubkey = ? AND revoked_at IS NULL")
      .run(now, id, owner);
    return Number(result.changes) > 0;
  }

  private modelUsage(session: string): ModelUsageRecord[] {
    return (this.db
      .prepare("SELECT * FROM usage_models WHERE session_pubkey = ? ORDER BY model_id")
      .all(session) as Row[]).map((row) => ({
      modelId: Number(row.model_id),
      promptTokens: BigInt(row.prompt_tokens as number),
      completionTokens: BigInt(row.completion_tokens as number),
    }));
  }

  getUsage(session: string): UsageRecord | null {
    const row = this.db.prepare("SELECT * FROM usage WHERE session_pubkey = ?").get(session) as Row | undefined;
    return row ? toUsage(row, this.modelUsage(session)) : null;
  }

  addUsage(
    session: string,
    modelId: number,
    prompt: number,
    completion: number,
    estimatedPrompt: number,
    now: number,
  ): void {
    // Both tables change together so a crash cannot leave them disagreeing.
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          `INSERT INTO usage_models (session_pubkey, model_id, prompt_tokens, completion_tokens) VALUES (?, ?, ?, ?)
           ON CONFLICT (session_pubkey, model_id) DO UPDATE SET
             prompt_tokens = prompt_tokens + excluded.prompt_tokens,
             completion_tokens = completion_tokens + excluded.completion_tokens`,
        )
        .run(session, modelId, prompt, completion);
      this.recordRequest(session, prompt, completion, estimatedPrompt, now);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private recordRequest(session: string, prompt: number, completion: number, estimatedPrompt: number, now: number): void {
    this.db
      .prepare(
        `INSERT INTO usage (session_pubkey, prompt_tokens, completion_tokens, estimated_prompt_tokens, requests, first_usage_at)
         VALUES (?, ?, ?, ?, 1, ?)
         ON CONFLICT (session_pubkey) DO UPDATE SET
           prompt_tokens = prompt_tokens + excluded.prompt_tokens,
           completion_tokens = completion_tokens + excluded.completion_tokens,
           estimated_prompt_tokens = estimated_prompt_tokens + excluded.estimated_prompt_tokens,
           requests = requests + 1`,
      )
      .run(session, prompt, completion, estimatedPrompt, now);
  }

  logRequest(entry: Omit<RequestRecord, "id" | "keyName">): void {
    this.db
      .prepare(
        `INSERT INTO requests (session_pubkey, key_id, model_id, prompt_tokens, completion_tokens, charge, client, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.sessionPubkey,
        entry.keyId,
        entry.modelId,
        entry.promptTokens,
        entry.completionTokens,
        entry.charge,
        entry.client,
        entry.createdAt,
      );
  }

  /** What one wallet sent from the dashboard's chat since a moment, across all its sessions and keys. */
  chatSince(owner: string, since: number, drawing: readonly number[]): { messages: number; pictures: number; oldest: number | null; oldestPicture: number | null } {
    const draws = `requests.model_id IN (${drawing.map(() => "?").join(", ") || "NULL"})`;
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS messages, MIN(requests.created_at) AS oldest,
                COUNT(CASE WHEN ${draws} THEN 1 END) AS pictures, MIN(CASE WHEN ${draws} THEN requests.created_at END) AS oldest_picture
         FROM requests JOIN api_keys ON api_keys.id = requests.key_id
         WHERE api_keys.owner_pubkey = ? AND requests.client = 'playground' AND requests.created_at > ?`,
      )
      .get(...drawing, ...drawing, owner, since) as Row;
    const time = (value: unknown) => (value === null ? null : Number(value));
    return { messages: Number(row.messages), pictures: Number(row.pictures), oldest: time(row.oldest), oldestPicture: time(row.oldest_picture) };
  }

  /** Newest first. */
  requestsFor(session: string, limit: number): RequestRecord[] {
    return (this.db
      .prepare(
        `SELECT requests.*, api_keys.name AS key_name FROM requests LEFT JOIN api_keys ON api_keys.id = requests.key_id
         WHERE requests.session_pubkey = ? ORDER BY requests.id DESC LIMIT ?`,
      )
      .all(session, limit) as Row[]).map((row) => ({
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

  requestClose(session: string, now: number): void {
    this.db
      .prepare(
        `INSERT INTO usage (session_pubkey, close_requested, first_usage_at) VALUES (?, 1, ?)
         ON CONFLICT (session_pubkey) DO UPDATE SET close_requested = 1`,
      )
      .run(session, now);
  }

  unsettled(): UsageRecord[] {
    return (this.db.prepare("SELECT * FROM usage WHERE settled_at IS NULL").all() as Row[]).map((row) =>
      toUsage(row, this.modelUsage(String(row.session_pubkey))),
    );
  }

  markSettled(session: string, signature: string, now: number): void {
    this.db
      .prepare("UPDATE usage SET settled_at = ?, settle_signature = ?, last_error = NULL WHERE session_pubkey = ?")
      .run(now, signature, session);
  }

  /** Usage that can no longer be billed, e.g. the session expired or was reclaimed first. */
  markUnbillable(session: string, reason: string, now: number): void {
    this.db
      .prepare("UPDATE usage SET settled_at = ?, settle_signature = NULL, last_error = ? WHERE session_pubkey = ?")
      .run(now, reason, session);
  }

  recordSettleError(session: string, error: string): void {
    this.db.prepare("UPDATE usage SET last_error = ? WHERE session_pubkey = ?").run(error, session);
  }

  insertTopUp(topUp: Pick<TopUpRecord, "id" | "requestId" | "ownerPubkey" | "amount" | "createdAt">): void {
    this.db
      .prepare("INSERT INTO topups (id, request_id, owner_pubkey, amount, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(topUp.id, topUp.requestId, topUp.ownerPubkey, topUp.amount, topUp.createdAt);
  }

  getTopUp(id: string): TopUpRecord | null {
    const row = this.db.prepare("SELECT * FROM topups WHERE id = ?").get(id) as Row | undefined;
    return row ? toTopUp(row) : null;
  }

  /** Newest first. */
  topUpsFor(owner: string): TopUpRecord[] {
    return (this.db.prepare("SELECT * FROM topups WHERE owner_pubkey = ? ORDER BY created_at DESC LIMIT 50").all(owner) as Row[]).map(toTopUp);
  }

  unfinishedTopUps(): TopUpRecord[] {
    return (this.db.prepare("SELECT * FROM topups WHERE status IN ('waiting', 'paid', 'sending') ORDER BY created_at").all() as Row[]).map(toTopUp);
  }

  // Each move names the state it leaves, so a stale caller changes nothing.
  markTopUpPaid(id: string): void {
    this.db.prepare("UPDATE topups SET status = 'paid', last_error = NULL WHERE id = ? AND status = 'waiting'").run(id);
  }

  markTopUpSending(id: string, signature: string, lastValidBlockHeight: bigint): void {
    const result = this.db
      .prepare("UPDATE topups SET status = 'sending', signature = ?, last_valid_block_height = ? WHERE id = ? AND status = 'paid'")
      .run(signature, lastValidBlockHeight, id);
    if (Number(result.changes) !== 1) throw new Error("top-up is not ready to send");
  }

  retryTopUp(id: string, reason: string): void {
    this.db
      .prepare("UPDATE topups SET status = 'paid', signature = NULL, last_valid_block_height = NULL, last_error = ? WHERE id = ? AND status = 'sending'")
      .run(reason, id);
  }

  markTopUpDelivered(id: string, now: number): void {
    this.db.prepare("UPDATE topups SET status = 'delivered', delivered_at = ?, last_error = NULL WHERE id = ? AND status = 'sending'").run(now, id);
  }

  closeTopUp(id: string, reason: string): void {
    this.db.prepare("UPDATE topups SET status = 'closed', last_error = ? WHERE id = ? AND status = 'waiting'").run(reason, id);
  }

  setTopUpError(id: string, reason: string): void {
    this.db.prepare("UPDATE topups SET last_error = ? WHERE id = ?").run(reason, id);
  }

  close(): void {
    this.db.close();
  }
}
