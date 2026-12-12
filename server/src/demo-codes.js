import { passcodeFor } from "./v2/auth.js";
import { loadKitData } from "./reset.js";
import { pool } from "./db.js";

console.log(`officer   ${passcodeFor("officer")}`);
for (const g of loadKitData().garages) console.log(`${g.garage_id}      ${passcodeFor(g.garage_id)}   ${g.name}`);
await pool.end();
