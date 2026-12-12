import React from "react";
import { createRoot } from "react-dom/client";

// Level 1 UI (file a claim, track a claim) is built in the next phase.
function App() {
  return (
    <main style={{ fontFamily: "system-ui", padding: "2rem" }}>
      <h1>ClaimDesk — Customer app</h1>
      <p>Scaffold only. The filing and tracking UI lands in the Level 1 frontend phase.</p>
      <p>
        This app will talk to the API on port 8000 via the Vite proxy (<code>/api/…</code>).
      </p>
    </main>
  );
}

createRoot(document.getElementById("root")).render(<App />);
