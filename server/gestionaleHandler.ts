import type { Request, Response } from "express";
import crypto from "node:crypto";
import { onRequest as gestionaleCloudflareHandler } from "../functions/api/gestionale.ts";
import { JWT_SECRET, nowIso } from "./store.ts";

/**
 * Adapter locale/Node.js per `/api/gestionale`:
 * - Se `NEON_GESTIONALE_DATABASE_URL` è configurata, esegue direttamente lo stesso handler Neon.
 * - Altrimenti fornisce un archivio persistente in memoria compatibile con il contratto API
 *   (evitando risposte HTML 404 in sviluppo locale).
 */

interface LocalCred {
  userId: string;
  email: string;
  passwordHash: string;
}

interface LocalProfiloRow {
  id: string;
  email: string;
  nome_completo: string | null;
  ragione_sociale: string | null;
  partita_iva: string | null;
  telefono: string | null;
  comune: string | null;
  provincia: string | null;
  ruolo: string;
  piano_stato: string;
  piano_scadenza: string | null;
  created_at: string;
  updated_at: string;
}

interface LocalTrialRow {
  device_id: string;
  user_id: string | null;
  profilo_id: string | null;
  started_at: string;
  expires_at: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

const memCredentials = new Map<string, LocalCred>();
const memProfili = new Map<string, LocalProfiloRow>();
const memTrials = new Map<string, LocalTrialRow>();
const memPreventivi = new Map<string, Array<Record<string, unknown>>>();
const memInterventi = new Map<string, Array<Record<string, unknown>>>();
const memImpostazioni = new Map<string, Record<string, unknown>>();

const TRIAL_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_REGEX.test(v.trim());
}

function hashNodePassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("base64url");
  const derived = crypto.scryptSync(password, salt, 32).toString("base64url");
  return `scrypt$${salt}$${derived}`;
}

function verifyNodePassword(password: string, stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const expected = Buffer.from(parts[2], "base64url");
  const actual = crypto.scryptSync(password, parts[1], expected.length);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function signDevToken(userId: string, email: string, secret: string): string {
  const payload = { sub: userId, email, exp: Date.now() + SESSION_TTL_MS };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(payloadB64).digest("base64url");
  return `${payloadB64}.${sig}`;
}

function verifyDevToken(req: Request, secret: string): { sub: string; email: string } | null {
  const auth = req.headers.authorization || "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const cookieToken = typeof req.cookies?.gestionale_session === "string" ? req.cookies.gestionale_session : "";
  const token = bearer || cookieToken;
  const idx = token.indexOf(".");
  if (idx <= 0) return null;
  const payloadB64 = token.slice(0, idx);
  const sigB64 = token.slice(idx + 1);
  const expected = crypto.createHmac("sha256", secret).update(payloadB64).digest();
  const provided = Buffer.from(sigB64, "base64url");
  if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as {
      sub?: string;
      email?: string;
      exp?: number;
    };
    if (!parsed.sub || !parsed.exp || Date.now() > parsed.exp) return null;
    return { sub: parsed.sub, email: parsed.email || "" };
  } catch {
    return null;
  }
}

function isDevPlanActive(profilo: LocalProfiloRow | null): boolean {
  if (!profilo) return false;
  const stato = String(profilo.piano_stato || "").trim().toLowerCase();
  if (stato !== "active" && stato !== "attivo" && stato !== "pro") {
    return false;
  }
  if (!profilo.piano_scadenza) return true;
  const expMs = Date.parse(String(profilo.piano_scadenza));
  return Number.isFinite(expMs) && expMs > Date.now();
}

function evaluateDevAccess(params: {
  userId?: string | null;
  deviceId?: string | null;
  profiloId?: string | null;
  autoRegister?: boolean;
}) {
  let trial: LocalTrialRow | null = null;
  if (params.deviceId) {
    trial = memTrials.get(params.deviceId) ?? null;
    if (!trial && params.autoRegister) {
      const started = nowIso();
      const expires = new Date(Date.now() + TRIAL_MS).toISOString();
      trial = {
        device_id: params.deviceId,
        user_id: params.userId || null,
        profilo_id: isUuid(params.profiloId) ? params.profiloId : isUuid(params.userId) ? params.userId : null,
        started_at: started,
        expires_at: expires,
        is_active: true,
        created_at: started,
        updated_at: started,
      };
      memTrials.set(params.deviceId, trial);
    } else if (trial) {
      const expMsExisting = Date.parse(trial.expires_at);
      trial = {
        ...trial,
        is_active: Boolean(trial.is_active) && Number.isFinite(expMsExisting) && expMsExisting > Date.now(),
      };
      memTrials.set(params.deviceId, trial);
    }
  }

  const targetProfiloId = isUuid(params.profiloId)
    ? params.profiloId
    : isUuid(params.userId)
      ? params.userId
      : isUuid(trial?.profilo_id)
        ? trial!.profilo_id!
        : null;
  const profilo = targetProfiloId ? memProfili.get(targetProfiloId) ?? null : null;

  if (isDevPlanActive(profilo)) {
    return {
      accessState: "active" as const,
      canUseCloud: true,
      canUseAdvanced: true,
      daysRemaining: 0,
      trial,
      profilo,
      reason: "Abbonamento CasaLavoroPRO attivo.",
    };
  }

  const expMs = trial ? Date.parse(trial.expires_at) : Number.NaN;
  if (trial && trial.is_active && Number.isFinite(expMs) && expMs > Date.now()) {
    const daysRemaining = Math.max(1, Math.ceil((expMs - Date.now()) / 86_400_000));
    return {
      accessState: "trial_active" as const,
      canUseCloud: true,
      canUseAdvanced: true,
      daysRemaining,
      trial,
      profilo,
      reason: `Periodo di prova attivo (${daysRemaining} giorni rimanenti).`,
    };
  }

  if (profilo) {
    return {
      accessState: "needs_subscription" as const,
      canUseCloud: false,
      canUseAdvanced: false,
      daysRemaining: 0,
      trial,
      profilo,
      reason: "Periodo di prova terminato. Attiva l'abbonamento completo (sito + gestionale).",
    };
  }

  return {
    accessState: "needs_registration" as const,
    canUseCloud: false,
    canUseAdvanced: false,
    daysRemaining: 0,
    trial,
    profilo: null,
    reason: "Periodo di prova terminato. Registrati su CasaLavoroPRO per continuare.",
  };
}

export async function handleGestionaleRequest(req: Request, res: Response): Promise<void> {
  const neonUrl = process.env.NEON_GESTIONALE_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();
  const sessionSecret = process.env.GESTIONALE_SESSION_SECRET?.trim() || JWT_SECRET;

  // Quando Neon è configurato, delega allo stesso handler Fetch/Web utilizzato su Cloudflare Pages
  if (neonUrl) {
    const fullUrl = `${req.protocol}://${req.get("host") || "localhost:3000"}${req.originalUrl}`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join("; "));
    }
    const bodyText =
      req.method === "POST"
        ? typeof req.body === "string"
          ? req.body
          : JSON.stringify(req.body || {})
        : undefined;
    const webReq = new Request(fullUrl, {
      method: req.method,
      headers,
      body: bodyText,
    });
    const webRes = await gestionaleCloudflareHandler({
      request: webReq,
      env: {
        NEON_GESTIONALE_DATABASE_URL: neonUrl,
        DATABASE_URL: neonUrl,
        GESTIONALE_SESSION_SECRET: sessionSecret,
        SSO_SHARED_SECRET: process.env.SSO_SHARED_SECRET?.trim() || sessionSecret,
        JWT_SECRET: sessionSecret,
      },
    });
    webRes.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });
    res.status(webRes.status).send(await webRes.text());
    return;
  }

  // Modalità dev locale senza Neon configurato
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    const resource = String(req.query.resource || "").trim();
    const userId = typeof req.query.userId === "string" ? req.query.userId.trim() : null;
    const deviceId = typeof req.query.deviceId === "string" ? req.query.deviceId.trim() : null;
    const profiloId = typeof req.query.profiloId === "string" ? req.query.profiloId.trim() : null;

    if (resource === "access_status") {
      if (!deviceId && !userId) {
        res.status(400).json({ ok: false, code: "MISSING_IDENTIFIER", error: "Specifica 'deviceId' o 'userId'." });
        return;
      }
      res.json({ ok: true, resource, ...evaluateDevAccess({ userId, deviceId, profiloId, autoRegister: false }) });
      return;
    }

    if (["preventivi", "interventi", "impostazioni_utente", "profile", "profili"].includes(resource)) {
      if (!userId) {
        res.status(400).json({ ok: false, code: "MISSING_USER_ID", error: "Parametro 'userId' mancante." });
        return;
      }
      const sess = verifyDevToken(req, sessionSecret);
      if (!sess || sess.sub !== userId) {
        res.status(401).json({ ok: false, code: "UNAUTHORIZED", error: "Sessione non valida o scaduta." });
        return;
      }
      if (resource === "profile" || resource === "profili") {
        res.json({ ok: true, resource, item: memProfili.get(userId) || null });
        return;
      }
      const access = evaluateDevAccess({ userId, deviceId, profiloId, autoRegister: false });
      if (!access.canUseCloud) {
        res.status(403).json({
          ok: false,
          code: "ACCESS_BLOCKED",
          accessState: access.accessState,
          trial: access.trial,
          profilo: access.profilo,
          error: access.reason,
        });
        return;
      }
      if (resource === "preventivi") {
        res.json({ ok: true, resource, items: memPreventivi.get(userId) || [] });
        return;
      }
      if (resource === "interventi") {
        res.json({ ok: true, resource, items: memInterventi.get(userId) || [] });
        return;
      }
      res.json({ ok: true, resource, item: memImpostazioni.get(userId) || null });
      return;
    }

    if (resource === "device_trials") {
      if (!deviceId) {
        res.status(400).json({ ok: false, code: "MISSING_DEVICE_ID", error: "Parametro 'deviceId' mancante." });
        return;
      }
      res.json({ ok: true, resource, item: memTrials.get(deviceId) || null });
      return;
    }

    res.status(400).json({ ok: false, code: "INVALID_RESOURCE", error: "Risorsa non valida." });
    return;
  }

  if (req.method === "POST") {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const resource = String(body.resource || "").trim();
    const userId = typeof body.userId === "string" ? body.userId.trim() : null;
    const deviceId = typeof body.deviceId === "string" ? body.deviceId.trim() : null;
    const profiloId = typeof body.profiloId === "string" ? body.profiloId.trim() : null;
    const rawPayload = body.payload !== undefined ? body.payload : body.data;
    const data =
      rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload)
        ? (rawPayload as Record<string, unknown>)
        : {};

    if (resource === "auth") {
      const action = String(data.action || "").trim();

      if (action === "sso_exchange") {
        const ssoToken = typeof data.ssoToken === "string" ? data.ssoToken.trim() : "";
        const ssoSecret = process.env.SSO_SHARED_SECRET?.trim() || sessionSecret;
        const dotIdx = ssoToken.indexOf(".");
        if (dotIdx <= 0) {
          res.status(401).json({ ok: false, code: "INVALID_SSO_TOKEN", error: "Token SSO non valido." });
          return;
        }
        const payloadB64 = ssoToken.slice(0, dotIdx);
        const sigB64 = ssoToken.slice(dotIdx + 1);
        const expected = crypto.createHmac("sha256", ssoSecret).update(payloadB64).digest();
        const provided = Buffer.from(sigB64, "base64url");
        if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
          res.status(401).json({ ok: false, code: "INVALID_SSO_TOKEN", error: "Firma SSO non valida." });
          return;
        }
        try {
          const parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as Record<string, unknown>;
          if (parsed.type !== "sso_handoff" || typeof parsed.exp !== "number" || Date.now() > parsed.exp) {
            res.status(401).json({ ok: false, code: "EXPIRED_SSO_TOKEN", error: "Token SSO scaduto." });
            return;
          }
          const ssoEmail = String(parsed.email || "").trim().toLowerCase();
          if (!ssoEmail || !ssoEmail.includes("@")) {
            res.status(401).json({ ok: false, code: "INVALID_SSO_TOKEN", error: "Email mancante nel token SSO." });
            return;
          }
          const existingCred = memCredentials.get(ssoEmail);
          const targetId = existingCred?.userId || (isUuid(parsed.sub) ? String(parsed.sub) : crypto.randomUUID());
          const existingProf = memProfili.get(targetId);
          const now = nowIso();
          const profiloRow: LocalProfiloRow = {
            id: targetId,
            email: ssoEmail,
            nome_completo: typeof parsed.name === "string" ? parsed.name : existingProf?.nome_completo || null,
            ragione_sociale: typeof parsed.ragione_sociale === "string" ? parsed.ragione_sociale : existingProf?.ragione_sociale || null,
            partita_iva: typeof parsed.partita_iva === "string" ? parsed.partita_iva : existingProf?.partita_iva || null,
            telefono: typeof parsed.telefono === "string" ? parsed.telefono : existingProf?.telefono || null,
            comune: existingProf?.comune || null,
            provincia: existingProf?.provincia || null,
            ruolo: parsed.role === "privato" ? "privato" : "azienda",
            piano_stato: existingProf?.piano_stato || "trial",
            piano_scadenza: existingProf?.piano_scadenza || null,
            created_at: existingProf?.created_at || now,
            updated_at: now,
          };
          memProfili.set(targetId, profiloRow);
          const access = evaluateDevAccess({ userId: targetId, deviceId, profiloId: targetId, autoRegister: Boolean(deviceId) });
          const sessionToken = signDevToken(targetId, ssoEmail, sessionSecret);
          const isSecure = req.secure || req.headers["x-forwarded-proto"] === "https";
          res.cookie("gestionale_session", sessionToken, {
            httpOnly: true,
            sameSite: isSecure ? "none" : "lax",
            secure: isSecure,
            ...(isSecure ? { partitioned: true } : {}),
            path: "/",
            maxAge: SESSION_TTL_MS,
          });
          res.json({ ok: true, resource, item: profiloRow, access, sessionToken });
          return;
        } catch {
          res.status(401).json({ ok: false, code: "INVALID_SSO_TOKEN", error: "Token SSO malformato." });
          return;
        }
      }

      const email = String(data.email || "").trim().toLowerCase();
      const password = typeof data.password === "string" ? data.password : "";

      if (!email || !email.includes("@")) {
        res.status(400).json({ ok: false, code: "INVALID_EMAIL", error: "Inserisci un indirizzo email valido." });
        return;
      }

      if (action === "register") {
        if (password.length < 6) {
          res.status(400).json({ ok: false, code: "WEAK_PASSWORD", error: "La password deve avere almeno 6 caratteri." });
          return;
        }
        if (memCredentials.has(email)) {
          res.status(409).json({ ok: false, code: "EMAIL_EXISTS", error: "Questa email è già registrata. Vai su Accedi." });
          return;
        }
        const newId = isUuid(userId) ? userId : crypto.randomUUID();
        const now = nowIso();
        const profiloRow: LocalProfiloRow = {
          id: newId,
          email,
          nome_completo: typeof data.nome_completo === "string" ? data.nome_completo : null,
          ragione_sociale: typeof data.ragione_sociale === "string" ? data.ragione_sociale : null,
          partita_iva: null,
          telefono: typeof data.telefono === "string" ? data.telefono : null,
          comune: null,
          provincia: null,
          ruolo: data.ruolo === "privato" ? "privato" : "azienda",
          piano_stato: "trial",
          piano_scadenza: null,
          created_at: now,
          updated_at: now,
        };
        memProfili.set(newId, profiloRow);
        memCredentials.set(email, { userId: newId, email, passwordHash: hashNodePassword(password) });
        const access = evaluateDevAccess({ userId: newId, deviceId, profiloId: newId, autoRegister: Boolean(deviceId) });
        const sessionToken = signDevToken(newId, email, sessionSecret);
        const isSecure = req.secure || req.headers["x-forwarded-proto"] === "https";
        res.cookie("gestionale_session", sessionToken, {
          httpOnly: true,
          sameSite: isSecure ? "none" : "lax",
          secure: isSecure,
          ...(isSecure ? { partitioned: true } : {}),
          path: "/",
          maxAge: SESSION_TTL_MS,
        });
        res.json({ ok: true, resource, item: profiloRow, access, sessionToken });
        return;
      }

      if (action === "login") {
        const cred = memCredentials.get(email);
        if (!cred || !verifyNodePassword(password, cred.passwordHash)) {
          res.status(401).json({ ok: false, code: "INVALID_CREDENTIALS", error: "Email o password non validi." });
          return;
        }
        const profiloRow = memProfili.get(cred.userId) ?? null;
        const access = evaluateDevAccess({ userId: cred.userId, deviceId, profiloId: cred.userId, autoRegister: false });
        const sessionToken = signDevToken(cred.userId, email, sessionSecret);
        const isSecure = req.secure || req.headers["x-forwarded-proto"] === "https";
        res.cookie("gestionale_session", sessionToken, {
          httpOnly: true,
          sameSite: isSecure ? "none" : "lax",
          secure: isSecure,
          ...(isSecure ? { partitioned: true } : {}),
          path: "/",
          maxAge: SESSION_TTL_MS,
        });
        res.json({ ok: true, resource, item: profiloRow, access, sessionToken });
        return;
      }

      res.status(400).json({ ok: false, code: "INVALID_AUTH_ACTION", error: "Azione auth non valida." });
      return;
    }

    if (resource === "access_status") {
      if (
        "expires_at" in data ||
        "started_at" in data ||
        "is_active" in data ||
        "trial_days" in data ||
        "trialDays" in data ||
        "duration" in data ||
        "duration_days" in data ||
        "piano_stato" in data ||
        "piano_scadenza" in data
      ) {
        res.status(403).json({
          ok: false,
          code: "FORBIDDEN_SERVER_MANAGED_FIELD",
          error: "Date di prova, durata e stato piano sono gestiti esclusivamente dal server.",
        });
        return;
      }
      res.json({
        ok: true,
        resource,
        ...evaluateDevAccess({ userId, deviceId, profiloId, autoRegister: Boolean(deviceId) }),
      });
      return;
    }

    if (resource === "device_trials") {
      if (!deviceId) {
        res.status(400).json({ ok: false, code: "MISSING_DEVICE_ID", error: "Parametro 'deviceId' mancante." });
        return;
      }
      if (
        "expires_at" in data ||
        "started_at" in data ||
        "is_active" in data ||
        "trial_days" in data ||
        "trialDays" in data ||
        "duration" in data ||
        "duration_days" in data
      ) {
        res.status(403).json({
          ok: false,
          code: "FORBIDDEN_TRIAL_OVERRIDE",
          error: "Scadenza e stato della prova sono calcolati esclusivamente sul server.",
        });
        return;
      }
      const access = evaluateDevAccess({ userId, deviceId, profiloId, autoRegister: true });
      res.json({ ok: true, resource, item: access.trial, access });
      return;
    }

    if (!userId) {
      res.status(400).json({ ok: false, code: "MISSING_USER_ID", error: "Parametro 'userId' mancante." });
      return;
    }
    const sess = verifyDevToken(req, sessionSecret);
    if (!sess || sess.sub !== userId) {
      res.status(401).json({ ok: false, code: "UNAUTHORIZED", error: "Sessione non valida o scaduta. Accedi nuovamente." });
      return;
    }

    if (resource === "profile" || resource === "profili") {
      if (
        "piano_stato" in data ||
        "piano_scadenza" in data ||
        "stripe_customer_id" in data ||
        "stripe_subscription_id" in data
      ) {
        res.status(403).json({
          ok: false,
          code: "FORBIDDEN_PLAN_OVERRIDE",
          error: "piano_stato, piano_scadenza e campi Stripe non possono essere impostati o modificati dal client.",
        });
        return;
      }
      const existing = memProfili.get(userId);
      const now = nowIso();
      const updated: LocalProfiloRow = {
        id: userId,
        email: String(data.email || existing?.email || sess.email),
        nome_completo: typeof data.nome_completo === "string" ? data.nome_completo : existing?.nome_completo || null,
        ragione_sociale: typeof data.ragione_sociale === "string" ? data.ragione_sociale : existing?.ragione_sociale || null,
        partita_iva: typeof data.partita_iva === "string" ? data.partita_iva : existing?.partita_iva || null,
        telefono: typeof data.telefono === "string" ? data.telefono : existing?.telefono || null,
        comune: typeof data.comune === "string" ? data.comune : existing?.comune || null,
        provincia: typeof data.provincia === "string" ? data.provincia : existing?.provincia || null,
        ruolo: data.ruolo === "privato" ? "privato" : existing?.ruolo || "azienda",
        piano_stato: existing?.piano_stato || "trial",
        piano_scadenza: existing?.piano_scadenza || null,
        created_at: existing?.created_at || now,
        updated_at: now,
      };
      memProfili.set(userId, updated);
      const access = evaluateDevAccess({ userId, deviceId, profiloId: userId, autoRegister: false });
      res.json({ ok: true, resource, item: updated, access });
      return;
    }

    if (["impostazioni_utente", "preventivi", "interventi"].includes(resource)) {
      const access = evaluateDevAccess({ userId, deviceId, profiloId, autoRegister: false });
      if (!access.canUseCloud) {
        res.status(403).json({
          ok: false,
          code: "ACCESS_BLOCKED",
          accessState: access.accessState,
          trial: access.trial,
          profilo: access.profilo,
          error: access.reason,
        });
        return;
      }

      if (resource === "impostazioni_utente") {
        const item = { user_id: userId, profilo_id: profiloId, ...data, updated_at: nowIso() };
        memImpostazioni.set(userId, item);
        res.json({ ok: true, resource, item });
        return;
      }

      if (resource === "preventivi") {
        const list = memPreventivi.get(userId) || [];
        const itemId = isUuid(data.id) ? data.id : crypto.randomUUID();
        const item = { id: itemId, user_id: userId, ...data, updated_at: nowIso() };
        const idx = list.findIndex((x) => x.id === itemId);
        if (idx >= 0) list[idx] = item;
        else list.unshift(item);
        memPreventivi.set(userId, list);
        res.json({ ok: true, resource, item });
        return;
      }

      const list = memInterventi.get(userId) || [];
      const itemId = isUuid(data.id) ? data.id : crypto.randomUUID();
      const item = { id: itemId, user_id: userId, ...data, updated_at: nowIso() };
      const idx = list.findIndex((x) => x.id === itemId);
      if (idx >= 0) list[idx] = item;
      else list.unshift(item);
      memInterventi.set(userId, list);
      res.json({ ok: true, resource, item });
      return;
    }

    res.status(400).json({ ok: false, code: "INVALID_RESOURCE", error: "Risorsa non valida." });
    return;
  }

  res.status(405).json({ ok: false, code: "METHOD_NOT_ALLOWED", error: "Metodo non supportato." });
}
