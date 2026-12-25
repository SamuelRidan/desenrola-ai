import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";

function registerServiceWorker() {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;

  const register = () => {
    const baseUrl = import.meta.env.BASE_URL || "/";
    const swUrl = `${baseUrl}sw.js`;
    navigator.serviceWorker
      .register(swUrl, { scope: baseUrl })
      .catch((err) => {
        console.warn("Falha ao registrar Service Worker:", err);
      });
  };

  if (document.readyState === "complete") {
    register();
  } else {
    window.addEventListener("load", register, { once: true });
  }
}

registerServiceWorker();

createRoot(document.getElementById("root")!).render(<App />);
