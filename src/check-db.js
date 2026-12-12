import { pool } from "./db.js";

let client;
try {
  client = await pool.connect();
  const info = await client.query("select current_database() as db, version()");
  console.log(`Connected to "${info.rows[0].db}": ${info.rows[0].version}`);

  // Write and read back in a temp table, then roll back so nothing persists.
  await client.query("begin");
  try {
    await client.query("create temp table connection_check (note text)");
    await client.query("insert into connection_check values ($1)", ["hello"]);
    const { rows } = await client.query("select note from connection_check");
    if (rows[0]?.note !== "hello") throw new Error("read back the wrong value");
    console.log("Read/write inside transaction: OK");
  } finally {
    await client.query("rollback");
  }

  const after = await client.query("select to_regclass('connection_check') as t");
  if (after.rows[0].t !== null) throw new Error("rollback left the table behind");
  console.log("Rollback: OK");
} catch (err) {
  console.error("Database check failed:", err.message);
  process.exitCode = 1;
} finally {
  client?.release();
  await pool.end();
}
