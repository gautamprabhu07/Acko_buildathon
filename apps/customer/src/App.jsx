import React, { createContext, useContext, useEffect, useState } from "react";
import Home from "./screens/Home.jsx";
import FileClaim from "./screens/FileClaim.jsx";
import AiFiling from "./screens/AiFiling.jsx";
import ClaimTracking from "./screens/ClaimTracking.jsx";
import { Link, useLocation } from "./lib/router.jsx";
import { api } from "./lib/api.js";
import { Mark } from "./components/icons.jsx";

const MetaContext = createContext({ meta: null, metaError: false });

export function useMeta() {
  return useContext(MetaContext);
}

function SiteHeader({ pathname }) {
  return (
    <header className="site-header">
      <div className="container header-inner">
        <Link to="/" className="brand" aria-label="ClaimDesk home">
          <Mark />
          <span className="brand-name">ClaimDesk</span>
          <span className="brand-sub">SureDrive</span>
        </Link>
        <nav className="site-nav" aria-label="Main">
          <Link
            to="/file/ai"
            className="nav-link nav-link-ai"
            aria-current={pathname === "/file/ai" ? "page" : undefined}
          >
            <span className="nav-ai-spark" aria-hidden="true">✦</span> File with AI
          </Link>
          <Link
            to="/file"
            className="nav-link"
            aria-current={pathname === "/file" ? "page" : undefined}
          >
            File a claim
          </Link>
          <Link to="/#track" className="nav-link nav-link-quiet">
            Track a claim
          </Link>
        </nav>
      </div>
    </header>
  );
}

function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="container footer-inner">
        <p>ClaimDesk · A calmer way to claim.</p>
        <p className="footer-note">
          Demo experience for SureDrive motor insurance. Not a real insurer.
        </p>
      </div>
    </footer>
  );
}

export default function App() {
  const { pathname } = useLocation();
  const [meta, setMeta] = useState(null);
  const [metaError, setMetaError] = useState(false);

  useEffect(() => {
    let live = true;
    api
      .getMeta()
      .then((data) => {
        if (live) setMeta(data);
      })
      .catch(() => {
        if (live) setMetaError(true);
      });
    return () => {
      live = false;
    };
  }, []);

  const claimMatch = pathname.match(/^\/claim\/([^/]+)\/?$/);

  return (
    <MetaContext.Provider value={{ meta, metaError }}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <SiteHeader pathname={pathname} />
      <main id="main">
        {pathname === "/" && <Home />}
        {pathname === "/file" && <FileClaim />}
        {pathname === "/file/ai" && <AiFiling />}
        {claimMatch && (
          <ClaimTracking claimId={decodeURIComponent(claimMatch[1])} />
        )}
        {pathname !== "/" &&
          pathname !== "/file" &&
          pathname !== "/file/ai" &&
          !claimMatch && <NotFound />}
      </main>
      <SiteFooter />
    </MetaContext.Provider>
  );
}

function NotFound() {
  return (
    <div className="container narrow-page">
      <p className="eyebrow">Page not found</p>
      <h1 className="page-title">That page isn't here.</h1>
      <p className="lede">
        The link may be old, or there may be a typo. You can start a claim or
        track an existing one from the home page.
      </p>
      <div className="actions">
        <Link to="/" className="btn">
          Go home
        </Link>
      </div>
    </div>
  );
}
