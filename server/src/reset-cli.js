import { resetToSeed } from "./reset.js";
import { pool } from "./db.js";

const { policies, garages, claims } = await resetToSeed();
console.log(
  `Reset OK: ${claims} claims, ${policies} policies, ${garages} garages restored from seed data. Outbox cleared.`
);
await pool.end();
