import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, session } from "./api.js";
import Login from "./Login.jsx";
import Queue from "./Queue.jsx";
import Assignment from "./Assignment.jsx";
import "./styles.css";

function App() {
  const [me, setMe] = useState(session.get());
  const [garage, setGarage] = useState(null);
  const [hash, setHash] = useState(location.hash);

  useEffect(() => {
    const route = () => setHash(location.hash);
    const out = () => setMe(null);
    addEventListener("hashchange", route);
    addEventListener("signed-out", out);
    return () => {
      removeEventListener("hashchange", route);
      removeEventListener("signed-out", out);
    };
  }, []);

  useEffect(() => {
    setGarage(null);
    if (me)
      api("/garages")
        .then((r) => setGarage(r.garages.find((g) => g.garage_id === me.subject_id) || null))
        .catch(() => {});
  }, [me]);

  if (!me)
    return (
      <Login
        onLogin={(s) => {
          session.set(s);
          location.hash = "";
          setMe(s);
        }}
      />
    );

  const signOut = async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    session.clear();
    location.hash = "";
    setMe(null);
  };
  const id = hash.match(/^#\/assignment\/(.+)$/)?.[1];

  return (
    <>
      <header className="topbar">
        <a className="brand" href="#">ClaimDesk <span>Garage</span></a>
        <div className="who">
          <strong>{garage?.name ?? me.display_name}</strong>
          <span>
            {me.subject_id}
            {garage && ` · ${garage.city} · ${garage.network ? "Network garage" : "Non-network garage"}`}
          </span>
        </div>
        <button className="link" onClick={signOut}>Sign out</button>
      </header>
      <main>{id ? <Assignment key={id} id={id} /> : <Queue />}</main>
    </>
  );
}

createRoot(document.getElementById("root")).render(<App />);
