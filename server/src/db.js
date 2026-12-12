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
