import pg from "pg";

const { DATABASE_URL } = process.env;

if (!DATABASE_URL) {
  throw new Error("DATABASE_URL is not set. Add your Neon connection string to .env");
}

// Ask for full certificate verification explicitly; pg warns about "require".
const url = new URL(DATABASE_URL);
url.searchParams.set("sslmode", "verify-full");

export const pool = new pg.Pool({ connectionString: url.href });

// Keep DATE columns as plain "YYYY-MM-DD" strings: all kit timestamps are IST
// with no timezone suffix, and round-tripping through JS Date would shift them.
pg.types.setTypeParser(1082, (v) => v);

// Without this, an error on an idle connection would crash the process.
pool.on("error", (err) => console.error("Postgres pool error:", err.message));

export const query = (text, params) => pool.query(text, params);

/**
 * Retry `fn` when it fails with a PostgreSQL deadlock (40P01). `fn` must be a
 * complete, self-contained attempt (its own transaction) so a failed attempt
 * has been fully rolled back before the next one starts.
 */
export async function retryOnDeadlock(fn, { retries = 3 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (err.code === "40P01" && attempt < retries) continue;
      throw err;
    }
  }
}

// Every write transaction takes this advisory lock first, so all writers follow
// one lock order and can't deadlock against each other (TRUNCATE during reset vs
// row locks during claim writes used to cycle). Sessions running older code
// don't take the lock, so the retry below still matters.
export const WRITE_LOCK_KEY = 4231001;

/**
 * Run `fn(client)` inside one transaction that holds the global write lock.
 * On PostgreSQL deadlock (40P01) the whole transaction is retried, at most
 * `retries` times — a transaction can only be retried from the top, never
 * resumed, so `fn` must be idempotent-or-rolled-back (it always is: the
 * rollback discards the aborted attempt).
 */
export async function runWriteTransaction(fn, { retries = 3 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock($1)", [WRITE_LOCK_KEY]);
      const result = await fn(client);
      await client.query("commit");
      return result;
    } catch (err) {
      try {
        await client.query("rollback");
      } catch {
        // The connection may already be out of the failed transaction.
      }
      if (err.code === "40P01" && attempt < retries) {
        lastError = err;
        continue; // back off one event-loop tick before retrying
      }
      throw err;
    } finally {
      client.release();
    }
  }
  throw lastError;
}
