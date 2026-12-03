import {
  onRequest as handleGestionale,
  type GestionaleEnv,
} from "../functions/api/gestionale.ts";

interface AssetsFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface WorkerEnv extends GestionaleEnv {
  ASSETS: AssetsFetcher;
}

const FALLBACK_MANIFEST_JSON = JSON.stringify(
  {
    id: "/",
    name: "CasaLavoroPRO Gestionale",
    short_name: "CasaLavoroPRO",
    description:
      "Gestionale mobile preventivi per artigiani e imprese con calcolo IVA, bonus edilizi, PDF e invio WhatsApp.",
    start_url: "/?source=pwa",
    scope: "/",
    display: "standalone",
    orientation: "portrait-primary",
    theme_color: "#0B132B",
    background_color: "#0B132B",
    lang: "it-IT",
    categories: ["business", "productivity"],
    icons: [
      {
        src: "/pwa-192x192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/pwa-512x512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/pwa-maskable-512x512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  },
  null,
  2
);

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/manifest.json" || pathname === "/manifest.webmanifest") {
      try {
        const assetUrl = new URL("/manifest.json", request.url);
        const assetRes = await env.ASSETS.fetch(
          new Request(assetUrl.toString(), {
            method: "GET",
            headers: request.headers,
          })
        );
        const contentType = (assetRes.headers.get("Content-Type") || "").toLowerCase();
        if (assetRes.ok && !contentType.includes("text/html")) {
          const headers = new Headers(assetRes.headers);
          headers.set("Content-Type", "application/manifest+json; charset=utf-8");
          if (!headers.has("Cache-Control")) {
            headers.set("Cache-Control", "public, max-age=3600");
          }
          return new Response(assetRes.body, {
            status: assetRes.status,
            headers,
          });
        }
      } catch {
        // Prosegue con il fallback inline del manifest JSON
      }

      return new Response(FALLBACK_MANIFEST_JSON, {
        status: 200,
        headers: {
          "Content-Type": "application/manifest+json; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        },
      });
    }

    if (
      pathname === "/api/gestionale" ||
      pathname.startsWith("/api/gestionale/")
    ) {
      try {
        return await handleGestionale({ request, env });
      } catch (err) {
        console.error("[worker] Errore /api/gestionale:", err);
        return new Response(
          JSON.stringify({
            ok: false,
            code: "WORKER_INTERNAL_ERROR",
            error: "Errore interno del Worker durante la gestione della richiesta API.",
          }),
          {
            status: 500,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          }
        );
      }
    }

    if (pathname === "/api" || pathname === "/api/") {
      return new Response(
        JSON.stringify({ ok: true, service: "casalavoropro-gestionale" }),
        {
          status: 200,
          headers: { "Content-Type": "application/json; charset=utf-8" },
        }
      );
    }

    if (pathname.startsWith("/api/")) {
      return new Response(
        JSON.stringify({ ok: false, error: "Endpoint API non trovato." }),
        {
          status: 404,
          headers: { "Content-Type": "application/json; charset=utf-8" },
        }
      );
    }

    return env.ASSETS.fetch(request);
  },
};
