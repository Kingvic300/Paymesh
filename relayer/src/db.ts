export type Value = string | number | bigint | null;
export type Row = Record<string, unknown>;
export type Statement = { sql: string; args?: Value[] };
export type Result = { rows: Row[]; changes: number };

/** SQLite, either a file beside this process or a hosted Turso database that several processes share. */
export interface Database {
  run(sql: string, ...args: Value[]): Promise<Result>;
  /** All of them or none, with nothing from another request in between. */
  batch(statements: Statement[]): Promise<Result[]>;
  close(): void;
}

export async function openDatabase(path: string, authToken?: string): Promise<Database> {
  return /^(libsql|https):\/\//.test(path) ? openHosted(path, authToken) : openFile(path);
}

async function openFile(path: string): Promise<Database> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  const one = ({ sql, args = [] }: Statement): Result => {
    const statement = db.prepare(sql);
    if (statement.columns().length > 0) return { rows: statement.all(...args) as Row[], changes: 0 };
    return { rows: [], changes: Number(statement.run(...args).changes) };
  };
  return {
    run: async (sql, ...args) => one({ sql, args }),
    // No awaits inside, so no other request in this process can run between the statements.
    async batch(statements) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map(one);
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    close: () => db.close(),
  };
}

async function openHosted(url: string, authToken?: string): Promise<Database> {
  // The web build speaks HTTP only, so there is no native module to ship.
  const { createClient } = await import("@libsql/client/web");
  return fromLibsql(createClient({ url, authToken }));
}

type LibsqlResult = { columns: string[]; rows: ArrayLike<unknown>[]; rowsAffected: number };
type LibsqlClient = {
  execute(statement: { sql: string; args: Value[] }): Promise<LibsqlResult>;
  batch(statements: { sql: string; args: Value[] }[], mode: "write"): Promise<LibsqlResult[]>;
  close(): void;
};

export function fromLibsql(client: LibsqlClient): Database {
  // The client sends every JS number as a float; whole numbers go as integers instead.
  const statement = ({ sql, args = [] }: Statement) => ({
    sql,
    args: args.map((value) => (typeof value === "number" && Number.isInteger(value) ? BigInt(value) : value)),
  });
  const result = ({ columns, rows, rowsAffected }: LibsqlResult): Result => ({
    rows: rows.map((row) => Object.fromEntries(columns.map((column, i) => [column, row[i]]))),
    changes: rowsAffected,
  });
  return {
    run: async (sql, ...args) => result(await client.execute(statement({ sql, args }))),
    batch: async (statements) => (await client.batch(statements.map(statement), "write")).map(result),
    close: () => client.close(),
  };
}
