import React from "react";
import ReactDOM from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import "@/index.css";
import App from "@/App";
import { initPwaInstallListener } from "@/pwa/installPromptStore";

if (typeof window !== "undefined") {
  initPwaInstallListener();
  if (import.meta.env.PROD) {
    registerSW({ immediate: true });
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
