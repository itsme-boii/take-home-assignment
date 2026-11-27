import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Route, Routes, useLocation } from "react-router";
import { DocumentList } from "./pages/DocumentList.js";
import { DocumentPage } from "./pages/DocumentPage.js";
import "@fontsource-variable/figtree/index.css";
import "@fontsource/cormorant/latin-700.css";
import "@fontsource/cinzel/latin-600.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "./styles.css";

function Header() {
  const { pathname } = useLocation();
  return (
    <header className="app-header">
      <Link to="/" className="brand">
        Document Review<span>.</span>
      </Link>
      {pathname !== "/" && <Link to="/">All documents</Link>}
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
          <Route path="*" element={<p>Page not found.</p>} />
        </Routes>
      </main>
    </BrowserRouter>
  </StrictMode>,
);
