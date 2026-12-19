// SQLite on Bun (bun:sqlite) and on Node (node:sqlite), behind the few calls the server makes.
// The desktop app runs the server on Bun; the Android app runs it on Node, built into the app,
// because Bun has no Android build. Each runtime's module only loads on that runtime.
import { createRequire } from "node:module";

type Binding = string | bigint | number | boolean | null | Uint8Array;
type Bindings = Binding | Record<string, Binding>;

export type Changes = { changes: number; lastInsertRowid: number | bigint };

export interface Statement<Row = unknown, Params extends Bindings[] = Bindings[]> {
  /** The first row, or null when there is none. */
  get(...params: Params): Row | null;
  all(...params: Params): Row[];
  run(...params: Params): Changes;
  finalize(): void;
}

export interface Database {
  prepare<Row, Params extends Bindings | Bindings[]>(
    sql: string,
  ): Statement<Row, Params extends Bindings[] ? Params : [Params]>;
  /** The same as prepare. Kept for the calls that read like a one-off query. */
  query<Row, Params extends Bindings | Bindings[]>(
    sql: string,
  ): Statement<Row, Params extends Bindings[] ? Params : [Params]>;
  exec(sql: string): void;
  readonly inTransaction: boolean;
  close(): void;
}

// A computed name, so that `bun build --target=node` doesn't try to bundle the other runtime's module.
const load = createRequire(import.meta.url);
const moduleName = (name: string) => name;

/**
 * Open the database file at `path` (":memory:" for tests), creating it if needed. Named
 * parameters are written without their `$` in the bindings: `{ trackId }` for `$trackId`.
 */
export function openSqlite(path: string): Database {
  if (process.versions.bun) {
    const { Database } = load(moduleName("bun:sqlite")) as typeof import("bun:sqlite");
    return new Database(path, { create: true, strict: true }) as unknown as Database;
  }
  return openNode(path);
}

function openNode(path: string): Database {
  const { DatabaseSync } = load(moduleName("node:sqlite")) as typeof import("node:sqlite");
  const db = new DatabaseSync(path);
  if (typeof db.isTransaction !== "boolean")
    throw new Error(`Node ${process.version} is too old: Looptone needs Node 22.16 or newer.`);

  // bun:sqlite stores true and false as 1 and 0; node:sqlite refuses booleans.
  const bind = (value: Bindings): Bindings => {
    if (typeof value === "boolean") return value ? 1 : 0;
    if (value === null || typeof value !== "object" || value instanceof Uint8Array) return value;
    const out: Record<string, Binding> = {};
    for (const [key, v] of Object.entries(value)) out[key] = typeof v === "boolean" ? Number(v) : v;
    return out;
  };

  const prepare = (sql: string) => {
    const statement = db.prepare(sql);
    // Rows come back as plain objects, the way bun:sqlite gives them.
    const row = (r: unknown) => (r === undefined ? null : { ...(r as object) });
    return {
      // biome-ignore lint/suspicious/noExplicitAny: node:sqlite's own binding types.
      get: (...params: Bindings[]) => row(statement.get(...(params.map(bind) as any[]))),
      all: (...params: Bindings[]) =>
        // biome-ignore lint/suspicious/noExplicitAny: node:sqlite's own binding types.
        statement.all(...(params.map(bind) as any[])).map((r) => ({ ...r })),
      run: (...params: Bindings[]) => {
        // biome-ignore lint/suspicious/noExplicitAny: node:sqlite's own binding types.
        const { changes, lastInsertRowid } = statement.run(...(params.map(bind) as any[]));
        return { changes: Number(changes), lastInsertRowid };
      },
      // node:sqlite frees a statement when nothing refers to it any more.
      finalize: () => {},
    };
  };

  return {
    prepare,
    query: prepare,
    exec: (sql) => db.exec(sql),
    get inTransaction() {
      return db.isTransaction;
    },
    close: () => db.close(),
  } as Database;
}
