import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";
import "./clinical.css";
import "./clinicalStatus.css";
import "./loading.css";
import "./ward.css";
import "./patient.css";
import "./unified.css";
import "./print-forms.css";
import "./print.css";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found");
}

createRoot(rootEl).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
