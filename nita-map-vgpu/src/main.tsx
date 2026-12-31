import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

// Self-hosted offline fonts — zero external CDN calls (works in Airplane Mode!)
import "@fontsource-variable/google-sans";
import "@fontsource-variable/roboto";

import App from "./App";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
