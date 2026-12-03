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

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const { pathname } = new URL(request.url);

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
