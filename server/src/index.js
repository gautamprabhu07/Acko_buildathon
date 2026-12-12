import app from "./app.js";
import { runSlaJob } from "./repo/sla.js";
import { istNow } from "./lib/time.js";
import { cleanupUploads } from "./v2/files.js";

const PORT = process.env.PORT ?? 8000;

app.listen(PORT, () => {
  console.log(`ClaimDesk API listening on http://localhost:${PORT}`);
});

// B5: the SLA job runs on a schedule (default hourly) as well as on demand
// via POST /api/admin/run-sla. Actions are logged; each is transactional.
const SLA_INTERVAL_MS = Number(process.env.SLA_INTERVAL_MS ?? 60 * 60 * 1000);
setInterval(async () => {
  try {
    const actions = await runSlaJob(istNow());
    if (actions.length)
      console.log(
        `[sla ${istNow()}] ${actions.map((a) => `${a.claim_id}:${a.action}`).join(", ")}`
      );
  } catch (err) {
    console.error("SLA job failed:", err.message);
  }
}, SLA_INTERVAL_MS);

// Abandoned uploads: swept at start and then daily.
const sweep = () => cleanupUploads().catch((err) => console.error("Upload cleanup failed:", err.message));
sweep();
setInterval(sweep, 24 * 60 * 60 * 1000);
