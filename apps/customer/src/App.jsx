import React, { createContext, useContext, useEffect, useState } from "react";
import Home from "./screens/Home.jsx";
import FileClaim from "./screens/FileClaim.jsx";
import AiFiling from "./screens/AiFiling.jsx";
import ClaimTracking from "./screens/ClaimTracking.jsx";
import { Link, useLocation } from "./lib/router.jsx";
import { api, getSession } from "./lib/api.js";

const MetaContext = createContext({ meta: null });
export const useMeta = () => useContext(MetaContext);

function useSession() {
  const [session, setSession] = useState(getSession);
  useEffect(() => {
    const sync = () => setSession(getSession());
    window.addEventListener("claimdesk:session", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("claimdesk:session", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return session;
}

export default function App() {
  const { pathname, search } = useLocation();
  const session = useSession();
  const [meta, setMeta] = useState(null);
  const [metaError, setMetaError] = useState(false);
  const loadMeta = () => {
    setMetaError(false);
    api.meta().then(setMeta, () => setMetaError(true));
  };
  useEffect(loadMeta, []);

  const claim = pathname.match(/^\/claim\/([^/]+)\/?$/);
  const link = (to, label) => (
    <Link to={to} aria-current={pathname === to ? "page" : undefined}>{label}</Link>
  );

  return (
    <MetaContext.Provider value={{ meta }}>
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="site">
        <Link to="/" className="brand">ClaimDesk</Link>
        <nav aria-label="Main">
          {link("/", "My claims")}
          {link("/file", "File a claim")}
          {link("/file/ai", "Assistant")}
        </nav>
        {session && (
          <button type="button" className="link signout" onClick={() => api.signOut()}>
            Sign out<span className="who"> {session.display_name}</span>
          </button>
        )}
      </header>
      <main id="main">
        {metaError && (
          <div className="notice red banner" role="alert">
            <p>ClaimDesk isn't responding.</p>
            <button type="button" className="link" onClick={loadMeta}>Try again</button>
          </div>
        )}
        {pathname === "/" && <Home session={session} />}
        {pathname === "/file" && <FileClaim session={session} />}
        {pathname === "/file/ai" && <AiFiling session={session} />}
        {claim && <ClaimTracking claimId={decodeURIComponent(claim[1])} session={session} justFiled={search.includes("filed=1")} />}
        {!claim && !["/", "/file", "/file/ai"].includes(pathname) && (
          <div className="page narrow">
            <h1>That page isn't here.</h1>
            <Link to="/" className="btn">Go home</Link>
          </div>
        )}
      </main>
      <footer className="site">Demo experience for SureDrive motor insurance. Not a real insurer.</footer>
    </MetaContext.Provider>
  );
}
