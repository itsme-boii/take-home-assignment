import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Route, Routes, useLocation } from "react-router";
import { api } from "./api.js";
import { DocumentList } from "./pages/DocumentList.js";
import { DocumentPage } from "./pages/DocumentPage.js";
import { DevDashboard } from "./pages/dev/DevDashboard.js";
import "@fontsource-variable/figtree/index.css";
import "@fontsource/cormorant/latin-700.css";
import "@fontsource/cinzel/latin-600.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "./styles.css";

function Header() {
  const { pathname } = useLocation();
  const [devDashboard, setDevDashboard] = useState(false);

  useEffect(() => {
    api.health().then(
      (health) => setDevDashboard(health.devDashboard),
      () => {},
    );
  }, []);

  return (
    <header className="app-header">
      <Link to="/" className="brand">
        Document Review<span>.</span>
      </Link>
      <nav>
        {pathname !== "/" && <Link to="/">All documents</Link>}
        {devDashboard && !pathname.startsWith("/dev") && <Link to="/dev">Behind the scenes</Link>}
      </nav>
    </header>
  );
}

const root = document.getElementById("root") as HTMLElement;

createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <Header />
      <main>
        <Routes>
          <Route path="/" element={<DocumentList />} />
          <Route path="/documents/:id" element={<DocumentPage />} />
          <Route path="/dev/*" element={<DevDashboard />} />
          <Route path="*" element={<p>Page not found.</p>} />
        </Routes>
      </main>
    </BrowserRouter>
  </StrictMode>,
);
