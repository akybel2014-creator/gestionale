import path from "path";
import { fileURLToPath } from "url";
import express from "express";
import cookieParser from "cookie-parser";
import { createServer as createViteServer } from "vite";
import { seedDemoData } from "./server/store.ts";
import { apiRouter } from "./server/routes.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  seedDemoData();

  const app = express();
  app.set("trust proxy", 1);

  app.use(cookieParser());
  app.use(express.json({ limit: "15mb" }));

  const ALLOWED_ORIGIN_EXACT = new Set([
    "https://casalavoropro.pages.dev",
    "https://casalavoropro.com",
    "https://www.casalavoropro.com",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
  ]);
  const isAllowedOrigin = (origin: string): boolean => {
    if (ALLOWED_ORIGIN_EXACT.has(origin)) return true;
    try {
      const u = new URL(origin);
      if (u.protocol !== "https:") return false;
      return (
        u.hostname.endsWith(".casalavoropro.pages.dev") ||
        u.hostname.endsWith(".workers.dev") ||
        u.hostname.endsWith(".run.app")
      );
    } catch {
      return false;
    }
  };

  app.use("/api", (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && isAllowedOrigin(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  // Mount API routes
  app.use("/api", apiRouter);

  const isProd = process.env.NODE_ENV === "production";

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: "spa",
      plugins: [
        {
          name: "disable-vite-client-hmr-ws",
          enforce: "post",
          transform(code, id) {
            if (id.includes("vite/dist/client/client.mjs")) {
              return code
                .replace(
                  "transport.connect(createHMRHandler(handleMessage));",
                  "/* HMR disabled: WebSocket connect skipped */"
                )
                .replace('throw new Error("send was called before connect");', "return;")
                .replace('throw new Error("invoke was called before connect");', "return;");
            }
          },
        },
      ],
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const PORT = process.env.PORT ? parseInt(process.env.PORT) : 3000;
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`CasaLavoroPRO server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
