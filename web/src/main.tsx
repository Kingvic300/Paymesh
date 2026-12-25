import { lazy, StrictMode, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import { Landing } from "./landing/Landing";
import "./styles.css";

// The wallet and chain code loads only when someone opens the app.
const App = lazy(() => import("./App").then((module) => ({ default: module.App })));

// App pages live at #/name; plain #name links are sections of the landing page.
const inApp = () => window.location.hash.startsWith("#/");

function Root() {
  const [app, setApp] = useState(inApp);
  useEffect(() => {
    const onHash = () => setApp(inApp());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  if (!app) return <Landing />;
  return (
    <Suspense
      fallback={
        <div className="boot" role="status" aria-label="Opening Paymesh">
          <span className="bone" />
          <span className="bone" />
          <span className="bone" />
        </div>
      }
    >
      <App />
    </Suspense>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
