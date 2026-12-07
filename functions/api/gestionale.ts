import { neon, type NeonQueryFunction } from "@neondatabase/serverless";

/**
 * Tipi minimi compatibili con Cloudflare Pages Functions
 * (evitano la dipendenza obbligatoria da @cloudflare/workers-types in build locali Vite).
 */
export interface GestionaleEnv {
  NEON_GESTIONALE_DATABASE_URL?: string;
  DATABASE_URL?: string;
  GESTIONALE_SESSION_SECRET?: string;
  SSO_SHARED_SECRET?: string;
  JWT_SECRET?: string;
}

export interface CloudflarePagesContext {
  request: Request;
  env: GestionaleEnv;
}

type GestionaleResource =
  | "auth"
  | "access_status"
  | "preventivi"
  | "interventi"
  | "impostazioni_utente"
  | "device_trials"
  | "profile"
  | "profili";

type AccessState =
  | "trial_active"
  | "needs_registration"
  | "needs_subscription"
  | "active";

const ALLOWED_RESOURCES = new Set<GestionaleResource>([
  "auth",
  "access_status",
  "preventivi",
  "interventi",
  "impostazioni_utente",
  "device_trials",
  "profile",
  "profili",
]);

const ALLOWED_ORIGIN_EXACT = new Set([
  "https://casalavoropro.pages.dev",
  "https://casalavoropro.com",
  "https://www.casalavoropro.com",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
]);

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const MAX_BODY_BYTES = 256 * 1024; // 256 KB: blocca payload pesanti / Base64
const MAX_JSON_STRING_LEN = 8000;
const MAX_FOTO_URLS = 20;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

function isAllowedOrigin(origin: string): boolean {
  if (ALLOWED_ORIGIN_EXACT.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "https:") return false;
    return (
      parsed.hostname.endsWith(".casalavoropro.pages.dev") ||
      parsed.hostname.endsWith(".workers.dev") ||
      parsed.hostname.endsWith(".run.app")
    );
  } catch {
    return false;
  }
}

function buildSecurityHeaders(request: Request): Headers {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  });

  const origin = request.headers.get("Origin");
  if (origin && isAllowedOrigin(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
    headers.set("Access-Control-Allow-Credentials", "true");
    headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With");
  }

  return headers;
}

function jsonResponse(
  request: Request,
  status: number,
  payload: Record<string, unknown>,
  extraHeaders?: Record<string, string>
): Response {
  const headers = buildSecurityHeaders(request);
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  return new Response(JSON.stringify(payload), {
    status,
    headers,
  });
}

function buildSessionCookieHeader(request: Request, token: string): string {
  const isHttps = request.url.startsWith("https://");
  const sameSite = isHttps ? "None; Secure" : "Lax";
  return `gestionale_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`;
}

function readSessionCookie(request: Request): string {
  const cookieHeader = request.headers.get("Cookie") || "";
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === "gestionale_session") {
      try {
        return decodeURIComponent(part.slice(eqIdx + 1).trim());
      } catch {
        return part.slice(eqIdx + 1).trim();
      }
    }
  }
  return "";
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

function normalizeRequiredId(value: unknown, maxLen = 128): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) return null;
  if (/[\x00-\x1F\x7F]/.test(trimmed)) return null;
  return trimmed;
}

function normalizeOptionalString(value: unknown, maxLen = 500): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

function parseOptionalNumber(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === "") return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num * 100) / 100 : fallback;
}

function parseLimit(rawLimit: string | null): number {
  if (!rawLimit) return DEFAULT_LIMIT;
  const parsed = Number.parseInt(rawLimit, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_LIMIT;
  return Math.min(parsed, MAX_LIMIT);
}

function containsBase64OrBinaryPayload(value: unknown, depth = 0): string | null {
  if (depth > 8 || value === null || value === undefined) return null;

  if (typeof value === "string") {
    const trimmed = value.trim();
    const lower = trimmed.toLowerCase();
    if (
      lower.startsWith("data:") ||
      lower.includes(";base64,") ||
      lower.startsWith("javascript:")
    ) {
      return "Contenuto Base64 o schema URI non consentito nel payload JSON.";
    }
    if (trimmed.length > MAX_JSON_STRING_LEN) {
      return `Stringa troppo lunga (${trimmed.length} caratteri, max ${MAX_JSON_STRING_LEN}).`;
    }
    return null;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const err = containsBase64OrBinaryPayload(item, depth + 1);
      if (err) return err;
    }
    return null;
  }

  if (typeof value === "object") {
    for (const val of Object.values(value as Record<string, unknown>)) {
      const err = containsBase64OrBinaryPayload(val, depth + 1);
      if (err) return err;
    }
  }

  return null;
}

function validateFotoUrls(raw: unknown): { urls: string[]; error?: string } {
  if (raw === null || raw === undefined) return { urls: [] };
  if (!Array.isArray(raw)) {
    return { urls: [], error: "Il campo foto_urls deve essere un array di URL." };
  }
  if (raw.length > MAX_FOTO_URLS) {
    return {
      urls: [],
      error: `Massimo ${MAX_FOTO_URLS} URL consentiti in foto_urls.`,
    };
  }

  const sanitized: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      return { urls: [], error: "Ogni elemento di foto_urls deve essere una stringa URL." };
    }
    const url = item.trim();
    const lower = url.toLowerCase();
    if (!url) continue;
    if (lower.startsWith("data:") || lower.includes(";base64,") || lower.startsWith("javascript:")) {
      return {
        urls: [],
        error: "Upload Base64 non consentito in foto_urls: usa solo URL HTTPS o percorsi remoti.",
      };
    }
    if (url.length > 2048) {
      return { urls: [], error: "URL foto troppo lungo (max 2048 caratteri)." };
    }
    if (!lower.startsWith("https://") && !lower.startsWith("http://") && !url.startsWith("/")) {
      return {
        urls: [],
        error: "Ogni URL in foto_urls deve iniziare con https://, http:// o /.",
      };
    }
    sanitized.push(url);
  }

  return { urls: sanitized };
}

function parseJsonObjectField(
  raw: unknown,
  fieldName: string
): { value: Record<string, unknown>; error?: string } {
  if (raw === null || raw === undefined) return { value: {} };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { value: {}, error: `Il campo ${fieldName} deve essere un oggetto JSON.` };
  }
  const binaryError = containsBase64OrBinaryPayload(raw);
  if (binaryError) {
    return { value: {}, error: `${fieldName}: ${binaryError}` };
  }
  return { value: raw as Record<string, unknown> };
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((input.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function hashPasswordWebCrypto(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iterations = 100_000;
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    keyMaterial,
    256
  );
  return `pbkdf2_sha256$${iterations}$${bytesToBase64Url(salt)}$${bytesToBase64Url(new Uint8Array(derived))}`;
}

async function verifyPasswordWebCrypto(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
  const iterations = Number.parseInt(parts[1], 10);
  if (!Number.isFinite(iterations) || iterations < 10_000 || iterations > 500_000) return false;
  try {
    const salt = base64UrlToBytes(parts[2]);
    const expected = base64UrlToBytes(parts[3]);
    const keyMaterial = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      "PBKDF2",
      false,
      ["deriveBits"]
    );
    const derived = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
      keyMaterial,
      expected.length * 8
    );
    return timingSafeEqualBytes(new Uint8Array(derived), expected);
  } catch {
    return false;
  }
}

async function signSessionToken(
  userId: string,
  email: string,
  secret: string
): Promise<string> {
  const payload = {
    sub: userId,
    email,
    exp: Date.now() + SESSION_TTL_MS,
  };
  const payloadB64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign(
    "HMAC",
    hmacKey,
    new TextEncoder().encode(payloadB64)
  );
  return `${payloadB64}.${bytesToBase64Url(new Uint8Array(sigBuf))}`;
}

async function verifySessionToken(
  request: Request,
  secret: string
): Promise<{ sub: string; email: string } | null> {
  if (!secret) return null;
  const authHeader = request.headers.get("Authorization") || "";
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const token = bearerToken || readSessionCookie(request);
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0) return null;
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  try {
    const hmacKey = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const sigBytes = base64UrlToBytes(sigB64);
    const valid = await crypto.subtle.verify(
      "HMAC",
      hmacKey,
      sigBytes,
      new TextEncoder().encode(payloadB64)
    );
    if (!valid) return null;
    const parsed = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payloadB64))) as {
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

async function verifySsoHandoffToken(
  token: string,
  secret: string
): Promise<{
  sub: string;
  email: string;
  name: string | null;
  ragione_sociale: string | null;
  partita_iva: string | null;
  telefono: string | null;
  role: "azienda" | "privato";
} | null> {
  if (!secret || !token) return null;
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0) return null;
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  try {
    const hmacKey = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const valid = await crypto.subtle.verify(
      "HMAC",
      hmacKey,
      base64UrlToBytes(sigB64),
      new TextEncoder().encode(payloadB64)
    );
    if (!valid) return null;
    const parsed = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payloadB64))) as Record<string, unknown>;
    if (parsed.type !== "sso_handoff" || typeof parsed.exp !== "number" || Date.now() > parsed.exp) {
      return null;
    }
    const email = normalizeOptionalString(parsed.email, 254)?.toLowerCase() || "";
    if (!email || !email.includes("@")) return null;
    return {
      sub: String(parsed.sub || ""),
      email,
      name: normalizeOptionalString(parsed.name, 160),
      ragione_sociale: normalizeOptionalString(parsed.ragione_sociale, 200),
      partita_iva: normalizeOptionalString(parsed.partita_iva, 32),
      telefono: normalizeOptionalString(parsed.telefono, 40),
      role: parsed.role === "privato" ? "privato" : "azienda",
    };
  } catch {
    return null;
  }
}

const schemaReadyPromises = new Map<string, Promise<void>>();

const UNSUPPORTED_NEON_HTTP_PARAMS = new Set([
  "channel_binding",
  "uselibpqcompat",
  "pgbouncer",
  "connection_limit",
  "pool_timeout",
]);

function normalizeNeonDatabaseUrl(rawUrl: string): string {
  let cleaned = rawUrl.trim();

  // Gestisce eventuale copia-incolla con prefissi env (`DATABASE_URL=...`), `psql ...` o apici multipli
  for (let i = 0; i < 4; i += 1) {
    cleaned = cleaned.trim();
    if (/^[A-Z0-9_]+\s*=\s*/i.test(cleaned) && !/^postgres(?:ql)?:/i.test(cleaned)) {
      cleaned = cleaned.replace(/^[A-Z0-9_]+\s*=\s*/i, "").trim();
    }
    if (/^psql\s+/i.test(cleaned)) {
      cleaned = cleaned.replace(/^psql\s+/i, "").trim();
    }
    if (
      (cleaned.startsWith("'") && cleaned.endsWith("'")) ||
      (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("`") && cleaned.endsWith("`"))
    ) {
      cleaned = cleaned.slice(1, -1).trim();
    }
  }

  const schemeMatch = cleaned.match(/^(postgres(?:ql)?):\/\//i);
  if (!schemeMatch) {
    throw new Error("INVALID_NEON_URL_SCHEME");
  }

  // Parsing via `http://` garantisce la stessa compatibilità WHATWG URL del driver `@neondatabase/serverless`
  let parsed: URL;
  try {
    parsed = new URL(`http://${cleaned.slice(schemeMatch[0].length)}`);
  } catch {
    throw new Error("INVALID_NEON_URL_FORMAT");
  }

  if (!parsed.hostname || !parsed.pathname || parsed.pathname === "/") {
    throw new Error("INVALID_NEON_URL_PARTS");
  }

  // Rimuove parametri TCP/libpq o Prisma non supportati sul trasporto HTTP serverless (es. channel_binding=require)
  for (const key of Array.from(parsed.searchParams.keys())) {
    if (UNSUPPORTED_NEON_HTTP_PARAMS.has(key.toLowerCase())) {
      parsed.searchParams.delete(key);
    }
  }

  const hasSslMode = Array.from(parsed.searchParams.keys()).some(
    (key) => key.toLowerCase() === "sslmode"
  );
  if (!hasSslMode) {
    parsed.searchParams.set("sslmode", "require");
  }

  return `postgresql:${parsed.href.slice(parsed.protocol.length)}`;
}

function redactSecretsFromErrorText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed
    .replace(/postgres(?:ql)?:\/\/[^\s'"`]+/gi, "postgresql://[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .slice(0, 500);
}

function formatSafeNeonError(err: unknown): {
  name: string;
  code?: string;
  message: string;
  detail?: string;
  hint?: string;
} {
  const errObj = err && typeof err === "object" ? (err as Record<string, unknown>) : null;
  const sourceObj =
    errObj?.sourceError && typeof errObj.sourceError === "object"
      ? (errObj.sourceError as Record<string, unknown>)
      : null;

  const rawName =
    err instanceof Error
      ? err.name
      : typeof errObj?.name === "string"
        ? errObj.name
        : "Error";
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof errObj?.message === "string"
        ? errObj.message
        : String(err);

  const code =
    redactSecretsFromErrorText(errObj?.code) ?? redactSecretsFromErrorText(sourceObj?.code);
  const detail = redactSecretsFromErrorText(errObj?.detail);
  const hint = redactSecretsFromErrorText(errObj?.hint);
  const message = redactSecretsFromErrorText(rawMessage) || "Errore sconosciuto Neon";

  return {
    name: redactSecretsFromErrorText(rawName) || "Error",
    ...(code ? { code } : {}),
    message,
    ...(detail ? { detail } : {}),
    ...(hint ? { hint } : {}),
  };
}

async function ensureCredentialsTable(sql: NeonQueryFunction<false, false>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS gestionale_credentials (
      user_id UUID PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
}

async function ensureGestionaleSchema(
  sql: NeonQueryFunction<false, false>,
  dbKey: string
): Promise<void> {
  const existing = schemaReadyPromises.get(dbKey);
  if (existing) {
    return existing;
  }

  const initPromise = (async () => {
    const regRows = await sql`
      SELECT
        to_regclass('profile') AS profile,
        to_regclass('device_trials') AS device_trials,
        to_regclass('gestionale_credentials') AS gestionale_credentials,
        to_regclass('preventivi') AS preventivi,
        to_regclass('interventi') AS interventi,
        to_regclass('impostazioni_utente') AS impostazioni_utente
    `;
    const reg = (regRows[0] ?? {}) as Record<string, unknown>;
    const ddlStatements = [];

    if (!reg.profile) {
      ddlStatements.push(
        sql`
          CREATE TABLE IF NOT EXISTS profile (
            id UUID PRIMARY KEY,
            email TEXT NOT NULL,
            nome_completo TEXT,
            ragione_sociale TEXT,
            partita_iva TEXT,
            telefono TEXT,
            comune TEXT,
            provincia TEXT,
            ruolo TEXT NOT NULL DEFAULT 'azienda',
            piano_stato TEXT NOT NULL DEFAULT 'trial',
            piano_scadenza TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `,
        sql`CREATE INDEX IF NOT EXISTS idx_profile_lower_email ON profile (LOWER(email))`
      );
    } else {
      const colRows = await sql`
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'profile'
      `;
      const existingCols = new Set(
        colRows.map((row) => String((row as { column_name?: unknown }).column_name || "").toLowerCase())
      );
      if (!existingCols.has("email")) ddlStatements.push(sql`ALTER TABLE profile ADD COLUMN IF NOT EXISTS email TEXT`);
      if (!existingCols.has("nome_completo")) ddlStatements.push(sql`ALTER TABLE profile ADD COLUMN IF NOT EXISTS nome_completo TEXT`);
      if (!existingCols.has("ragione_sociale")) ddlStatements.push(sql`ALTER TABLE profile ADD COLUMN IF NOT EXISTS ragione_sociale TEXT`);
      if (!existingCols.has("partita_iva")) ddlStatements.push(sql`ALTER TABLE profile ADD COLUMN IF NOT EXISTS partita_iva TEXT`);
      if (!existingCols.has("telefono")) ddlStatements.push(sql`ALTER TABLE profile ADD COLUMN IF NOT EXISTS telefono TEXT`);
      if (!existingCols.has("comune")) ddlStatements.push(sql`ALTER TABLE profile ADD COLUMN IF NOT EXISTS comune TEXT`);
      if (!existingCols.has("provincia")) ddlStatements.push(sql`ALTER TABLE profile ADD COLUMN IF NOT EXISTS provincia TEXT`);
      if (!existingCols.has("ruolo")) ddlStatements.push(sql`ALTER TABLE profile ADD COLUMN IF NOT EXISTS ruolo TEXT NOT NULL DEFAULT 'azienda'`);
      if (!existingCols.has("piano_stato")) ddlStatements.push(sql`ALTER TABLE profile ADD COLUMN IF NOT EXISTS piano_stato TEXT NOT NULL DEFAULT 'trial'`);
      if (!existingCols.has("piano_scadenza")) ddlStatements.push(sql`ALTER TABLE profile ADD COLUMN IF NOT EXISTS piano_scadenza TIMESTAMPTZ`);
      if (!existingCols.has("created_at")) ddlStatements.push(sql`ALTER TABLE profile ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
      if (!existingCols.has("updated_at")) ddlStatements.push(sql`ALTER TABLE profile ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
      ddlStatements.push(sql`CREATE INDEX IF NOT EXISTS idx_profile_lower_email ON profile (LOWER(email))`);
    }

    if (!reg.device_trials) {
      ddlStatements.push(
        sql`
          CREATE TABLE IF NOT EXISTS device_trials (
            device_id TEXT PRIMARY KEY,
            user_id TEXT,
            profilo_id UUID,
            started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 days'),
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `,
        sql`CREATE INDEX IF NOT EXISTS idx_device_trials_user_id ON device_trials (user_id, expires_at DESC)`
      );
    }

    if (!reg.gestionale_credentials) {
      ddlStatements.push(
        sql`
          CREATE TABLE IF NOT EXISTS gestionale_credentials (
            user_id UUID PRIMARY KEY,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `
      );
    }

    if (!reg.preventivi) {
      ddlStatements.push(
        sql`
          CREATE TABLE IF NOT EXISTS preventivi (
            id UUID PRIMARY KEY,
            profilo_id UUID,
            user_id TEXT NOT NULL,
            numero_preventivo TEXT,
            cliente_nome TEXT NOT NULL DEFAULT 'Cliente Cantiere',
            cliente_contatto TEXT,
            titolo TEXT NOT NULL DEFAULT 'Preventivo',
            stato TEXT NOT NULL DEFAULT 'Bozza',
            imponibile NUMERIC(12, 2) NOT NULL DEFAULT 0,
            iva_importo NUMERIC(12, 2) NOT NULL DEFAULT 0,
            totale NUMERIC(12, 2) NOT NULL DEFAULT 0,
            dati_json JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `,
        sql`CREATE INDEX IF NOT EXISTS idx_preventivi_user_updated ON preventivi (user_id, updated_at DESC)`
      );
    }

    if (!reg.interventi) {
      ddlStatements.push(
        sql`
          CREATE TABLE IF NOT EXISTS interventi (
            id UUID PRIMARY KEY,
            profilo_id UUID,
            user_id TEXT NOT NULL,
            preventivo_id UUID,
            titolo TEXT NOT NULL,
            luogo TEXT,
            data_intervento TIMESTAMPTZ,
            stato TEXT NOT NULL DEFAULT 'pianificato',
            note TEXT,
            foto_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `,
        sql`CREATE INDEX IF NOT EXISTS idx_interventi_user_updated ON interventi (user_id, updated_at DESC)`
      );
    }

    if (!reg.impostazioni_utente) {
      ddlStatements.push(
        sql`
          CREATE TABLE IF NOT EXISTS impostazioni_utente (
            user_id TEXT PRIMARY KEY,
            profilo_id UUID,
            tariffa_oraria NUMERIC(10, 2) NOT NULL DEFAULT 35,
            aliquota_iva NUMERIC(5, 2) NOT NULL DEFAULT 22,
            prefisso_preventivo TEXT NOT NULL DEFAULT 'PRV',
            note_footer TEXT,
            dati_azienda_json JSONB NOT NULL DEFAULT '{}'::jsonb,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `
      );
    }

    if (ddlStatements.length > 0) {
      try {
        await sql.transaction(ddlStatements);
      } catch (ddlErr) {
        const pgCode =
          ddlErr && typeof ddlErr === "object" && "code" in ddlErr
            ? String((ddlErr as { code?: unknown }).code || "")
            : "";
        if (pgCode === "23505") {
          const retryReg = await sql`
            SELECT
              to_regclass('profile') AS profile,
              to_regclass('device_trials') AS device_trials,
              to_regclass('gestionale_credentials') AS gestionale_credentials,
              to_regclass('preventivi') AS preventivi,
              to_regclass('interventi') AS interventi,
              to_regclass('impostazioni_utente') AS impostazioni_utente
          `;
          const r = (retryReg[0] ?? {}) as Record<string, unknown>;
          if (
            r.profile &&
            r.device_trials &&
            r.gestionale_credentials &&
            r.preventivi &&
            r.interventi &&
            r.impostazioni_utente
          ) {
            return;
          }
        }
        throw ddlErr;
      }
    }
  })().catch((err) => {
    schemaReadyPromises.delete(dbKey);
    throw err;
  });

  schemaReadyPromises.set(dbKey, initPromise);
  return initPromise;
}

async function authorizeUserSession(
  request: Request,
  authSecret: string,
  targetUserId: string | null
): Promise<Response | null> {
  if (!authSecret) return null;
  const session = await verifySessionToken(request, authSecret);
  if (!session) {
    return jsonResponse(request, 401, {
      ok: false,
      code: "UNAUTHORIZED",
      error: "Sessione non valida o scaduta. Effettua di nuovo l'accesso.",
    });
  }
  if (targetUserId && session.sub !== targetUserId) {
    return jsonResponse(request, 403, {
      ok: false,
      code: "FORBIDDEN_USER_MISMATCH",
      error: "Accesso non autorizzato ai dati di un altro utente.",
    });
  }
  return null;
}

export async function onRequest(context: CloudflarePagesContext): Promise<Response> {
  const { request, env } = context;

  // Gestione preflight CORS
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: buildSecurityHeaders(request),
    });
  }

  if (request.method !== "GET" && request.method !== "POST") {
    return jsonResponse(request, 405, {
      ok: false,
      code: "METHOD_NOT_ALLOWED",
      error: "Metodo non supportato. Usa GET o POST.",
    });
  }

  const rawDbUrl = env.NEON_GESTIONALE_DATABASE_URL?.trim() || env.DATABASE_URL?.trim();
  if (!rawDbUrl) {
    return jsonResponse(request, 500, {
      ok: false,
      code: "MISSING_DB_CONFIG",
      error: "Variabile NEON_GESTIONALE_DATABASE_URL (o DATABASE_URL) non configurata sul server.",
    });
  }

  let dbUrl: string;
  try {
    dbUrl = normalizeNeonDatabaseUrl(rawDbUrl);
  } catch (urlErr) {
    console.error(
      "[api/gestionale] Connection string Neon non valida:",
      urlErr instanceof Error ? urlErr.message : urlErr
    );
    return jsonResponse(request, 500, {
      ok: false,
      code: "INVALID_DB_CONFIG",
      error: "Formato NEON_GESTIONALE_DATABASE_URL (o DATABASE_URL) non valido.",
    });
  }

  const authSecret =
    env.GESTIONALE_SESSION_SECRET?.trim() ||
    env.JWT_SECRET?.trim() ||
    env.SSO_SHARED_SECRET?.trim() ||
    "";
  const ssoSecret =
    env.SSO_SHARED_SECRET?.trim() ||
    env.GESTIONALE_SESSION_SECRET?.trim() ||
    env.JWT_SECRET?.trim() ||
    "";

  try {
    const sql = neon(dbUrl);
    await ensureGestionaleSchema(sql, dbUrl);
    if (request.method === "GET") {
      return await handleGet(request, sql, authSecret);
    }
    return await handlePost(request, sql, authSecret, ssoSecret);
  } catch (err) {
    const safeError = formatSafeNeonError(err);
    console.error(`[api/gestionale] Errore query Neon: ${JSON.stringify(safeError)}`);
    return jsonResponse(request, 502, {
      ok: false,
      code: "DATABASE_ERROR",
      error: "Errore temporaneo nella comunicazione con il database Neon.",
      details: safeError,
    });
  }
}

interface AccessEvaluationResult {
  accessState: AccessState;
  canUseCloud: boolean;
  canUseAdvanced: boolean;
  daysRemaining: number;
  trial: Record<string, unknown> | null;
  profilo: Record<string, unknown> | null;
  reason: string;
}

function isPlanActive(profilo: Record<string, unknown> | null): boolean {
  if (!profilo) return false;
  const stato = String(profilo.piano_stato || "").trim().toLowerCase();
  if (stato !== "active" && stato !== "attivo" && stato !== "pro") {
    return false;
  }
  if (!profilo.piano_scadenza) return true;
  const expMs = Date.parse(String(profilo.piano_scadenza));
  return Number.isFinite(expMs) && expMs > Date.now();
}

async function evaluateAccessAndPlan(
  sql: NeonQueryFunction<false, false>,
  params: {
    userId: string | null;
    deviceId: string | null;
    profiloId: string | null;
    autoRegisterDeviceTrial: boolean;
  }
): Promise<AccessEvaluationResult> {
  let trialRow: Record<string, unknown> | null = null;
  let profiloRow: Record<string, unknown> | null = null;

  // 1. Lookup o registrazione automatica (su richiesta esplicita) in device_trials
  if (params.deviceId) {
    if (params.autoRegisterDeviceTrial) {
      const validProfiloUuid = isUuid(params.profiloId)
        ? params.profiloId
        : isUuid(params.userId)
          ? params.userId
          : null;
      const inserted = await sql`
        INSERT INTO device_trials (
          device_id,
          user_id,
          profilo_id,
          started_at,
          expires_at,
          is_active,
          created_at,
          updated_at
        )
        VALUES (
          ${params.deviceId},
          ${params.userId},
          ${validProfiloUuid}::uuid,
          NOW(),
          NOW() + INTERVAL '30 days',
          true,
          NOW(),
          NOW()
        )
        ON CONFLICT (device_id) DO UPDATE SET
          user_id = COALESCE(device_trials.user_id, EXCLUDED.user_id),
          profilo_id = COALESCE(device_trials.profilo_id, EXCLUDED.profilo_id),
          is_active = (device_trials.is_active AND device_trials.expires_at > NOW()),
          updated_at = NOW()
        RETURNING
          device_id, user_id, profilo_id, started_at,
          expires_at, (expires_at > NOW() AND is_active) AS is_active,
          created_at, updated_at
      `;
      trialRow = inserted[0] ?? null;
    } else {
      const rows = await sql`
        SELECT
          device_id, user_id, profilo_id, started_at,
          expires_at, (expires_at > NOW() AND is_active) AS is_active,
          created_at, updated_at
        FROM device_trials
        WHERE device_id = ${params.deviceId}
        LIMIT 1
      `;
      trialRow = rows[0] ?? null;
    }
  } else if (params.userId) {
    const rows = await sql`
      SELECT
        device_id, user_id, profilo_id, started_at,
        expires_at, (expires_at > NOW() AND is_active) AS is_active,
        created_at, updated_at
      FROM device_trials
      WHERE user_id = ${params.userId}
      ORDER BY expires_at DESC
      LIMIT 1
    `;
    trialRow = rows[0] ?? null;
  }

  // 2. Lookup profilo gestionale su Neon (tabella `profile`, separata da `profili` del portale)
  const targetProfiloUuid = isUuid(params.profiloId)
    ? params.profiloId
    : isUuid(params.userId)
      ? params.userId
      : isUuid(trialRow?.profilo_id)
        ? String(trialRow?.profilo_id)
        : null;

  if (targetProfiloUuid) {
    const profRows = await sql`
      SELECT
        id, email, nome_completo, ragione_sociale, partita_iva,
        telefono, comune, provincia, ruolo, piano_stato,
        piano_scadenza, created_at, updated_at
      FROM profile
      WHERE id = ${targetProfiloUuid}::uuid
      LIMIT 1
    `;
    profiloRow = profRows[0] ?? null;
  }

  // 3. Abbonamento completo attivo -> accesso pieno
  if (isPlanActive(profiloRow)) {
    return {
      accessState: "active",
      canUseCloud: true,
      canUseAdvanced: true,
      daysRemaining: 0,
      trial: trialRow,
      profilo: profiloRow,
      reason: "Abbonamento CasaLavoroPRO attivo.",
    };
  }

  // 4. Periodo di prova dispositivo attivo -> accesso consentito in prova
  const trialExpiresMs = trialRow?.expires_at
    ? Date.parse(String(trialRow.expires_at))
    : Number.NaN;
  const trialActive =
    Boolean(trialRow?.is_active) && Number.isFinite(trialExpiresMs) && trialExpiresMs > Date.now();

  if (trialActive) {
    const daysRemaining = Math.max(
      1,
      Math.ceil((trialExpiresMs - Date.now()) / (24 * 60 * 60 * 1000))
    );
    return {
      accessState: "trial_active",
      canUseCloud: true,
      canUseAdvanced: true,
      daysRemaining,
      trial: trialRow,
      profilo: profiloRow,
      reason: `Periodo di prova attivo (${daysRemaining} giorni rimanenti).`,
    };
  }

  // 5. Prova scaduta o non presente -> blocca funzioni avanzate/cloud
  if (profiloRow) {
    return {
      accessState: "needs_subscription",
      canUseCloud: false,
      canUseAdvanced: false,
      daysRemaining: 0,
      trial: trialRow,
      profilo: profiloRow,
      reason:
        "Periodo di prova terminato. Attiva l'abbonamento completo (sito + gestionale) per sbloccare sync cloud e funzioni avanzate.",
    };
  }

  return {
    accessState: "needs_registration",
    canUseCloud: false,
    canUseAdvanced: false,
    daysRemaining: 0,
    trial: trialRow,
    profilo: null,
    reason:
      "Periodo di prova terminato. Registrati su CasaLavoroPRO e attiva l'abbonamento completo per continuare con cloud e funzioni avanzate.",
  };
}

function accessBlockedResponse(
  request: Request,
  access: AccessEvaluationResult
): Response {
  return jsonResponse(request, 403, {
    ok: false,
    code: "ACCESS_BLOCKED",
    accessState: access.accessState,
    trial: access.trial,
    profilo: access.profilo,
    error: access.reason,
  });
}

async function handleGet(
  request: Request,
  sql: NeonQueryFunction<false, false>,
  authSecret: string
): Promise<Response> {
  const url = new URL(request.url);
  const rawResource = url.searchParams.get("resource")?.trim() as GestionaleResource | undefined;

  if (!rawResource || !ALLOWED_RESOURCES.has(rawResource) || rawResource === "auth") {
    return jsonResponse(request, 400, {
      ok: false,
      code: "INVALID_RESOURCE",
      error:
        "Parametro 'resource' mancante o non valido. Valori ammessi: access_status, preventivi, interventi, impostazioni_utente, device_trials, profile.",
    });
  }

  const userId = normalizeRequiredId(url.searchParams.get("userId"));
  const deviceId = normalizeRequiredId(url.searchParams.get("deviceId"));
  const profiloId = normalizeRequiredId(url.searchParams.get("profiloId"));
  const limit = parseLimit(url.searchParams.get("limit"));

  switch (rawResource) {
    case "access_status": {
      if (!deviceId && !userId) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "MISSING_IDENTIFIER",
          error: "Specifica almeno 'deviceId' o 'userId' per verificare lo stato di accesso.",
        });
      }
      const access = await evaluateAccessAndPlan(sql, {
        userId,
        deviceId,
        profiloId,
        autoRegisterDeviceTrial: false,
      });
      return jsonResponse(request, 200, {
        ok: true,
        resource: rawResource,
        ...access,
      });
    }

    case "preventivi": {
      if (!userId) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "MISSING_USER_ID",
          error: "Parametro obbligatorio 'userId' mancante per la risorsa preventivi.",
        });
      }
      const authErr = await authorizeUserSession(request, authSecret, userId);
      if (authErr) return authErr;
      const access = await evaluateAccessAndPlan(sql, {
        userId,
        deviceId,
        profiloId,
        autoRegisterDeviceTrial: false,
      });
      if (!access.canUseCloud) {
        return accessBlockedResponse(request, access);
      }
      const rows = await sql`
        SELECT
          id,
          profilo_id,
          user_id,
          numero_preventivo,
          cliente_nome,
          cliente_contatto,
          titolo,
          stato,
          imponibile,
          iva_importo,
          totale,
          dati_json,
          created_at,
          updated_at
        FROM preventivi
        WHERE user_id = ${userId}
        ORDER BY updated_at DESC
        LIMIT ${limit}
      `;
      return jsonResponse(request, 200, {
        ok: true,
        resource: rawResource,
        items: rows,
        count: rows.length,
      });
    }

    case "interventi": {
      if (!userId) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "MISSING_USER_ID",
          error: "Parametro obbligatorio 'userId' mancante per la risorsa interventi.",
        });
      }
      const authErr = await authorizeUserSession(request, authSecret, userId);
      if (authErr) return authErr;
      const access = await evaluateAccessAndPlan(sql, {
        userId,
        deviceId,
        profiloId,
        autoRegisterDeviceTrial: false,
      });
      if (!access.canUseCloud) {
        return accessBlockedResponse(request, access);
      }
      const rows = await sql`
        SELECT
          id,
          profilo_id,
          user_id,
          preventivo_id,
          titolo,
          luogo,
          data_intervento,
          stato,
          note,
          foto_urls,
          created_at,
          updated_at
        FROM interventi
        WHERE user_id = ${userId}
        ORDER BY updated_at DESC
        LIMIT ${limit}
      `;
      return jsonResponse(request, 200, {
        ok: true,
        resource: rawResource,
        items: rows,
        count: rows.length,
      });
    }

    case "impostazioni_utente": {
      if (!userId) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "MISSING_USER_ID",
          error: "Parametro obbligatorio 'userId' mancante per impostazioni_utente.",
        });
      }
      const authErr = await authorizeUserSession(request, authSecret, userId);
      if (authErr) return authErr;
      const access = await evaluateAccessAndPlan(sql, {
        userId,
        deviceId,
        profiloId,
        autoRegisterDeviceTrial: false,
      });
      if (!access.canUseCloud) {
        return accessBlockedResponse(request, access);
      }
      const rows = await sql`
        SELECT
          user_id,
          profilo_id,
          tariffa_oraria,
          aliquota_iva,
          prefisso_preventivo,
          note_footer,
          dati_azienda_json,
          updated_at
        FROM impostazioni_utente
        WHERE user_id = ${userId}
        LIMIT 1
      `;
      return jsonResponse(request, 200, {
        ok: true,
        resource: rawResource,
        item: rows[0] ?? null,
      });
    }

    case "device_trials": {
      if (!deviceId) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "MISSING_DEVICE_ID",
          error: "Parametro obbligatorio 'deviceId' mancante per device_trials.",
        });
      }
      const rows = await sql`
        SELECT
          device_id,
          user_id,
          profilo_id,
          started_at,
          expires_at,
          (expires_at > NOW() AND is_active) AS is_active,
          created_at,
          updated_at
        FROM device_trials
        WHERE device_id = ${deviceId}
        LIMIT 1
      `;
      return jsonResponse(request, 200, {
        ok: true,
        resource: rawResource,
        item: rows[0] ?? null,
      });
    }

    case "profile":
    case "profili": {
      if (!userId || !isUuid(userId)) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "INVALID_USER_ID",
          error: "Parametro obbligatorio 'userId' mancante o non in formato UUID valido per profile.",
        });
      }
      const authErr = await authorizeUserSession(request, authSecret, userId);
      if (authErr) return authErr;
      const rows = await sql`
        SELECT
          id,
          email,
          nome_completo,
          ragione_sociale,
          partita_iva,
          telefono,
          comune,
          provincia,
          ruolo,
          piano_stato,
          piano_scadenza,
          created_at,
          updated_at
        FROM profile
        WHERE id = ${userId}::uuid
        LIMIT 1
      `;
      return jsonResponse(request, 200, {
        ok: true,
        resource: rawResource,
        item: rows[0] ?? null,
      });
    }
  }
}

async function handlePost(
  request: Request,
  sql: NeonQueryFunction<false, false>,
  authSecret: string,
  ssoSecret: string
): Promise<Response> {
  const contentType = request.headers.get("Content-Type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return jsonResponse(request, 415, {
      ok: false,
      code: "UNSUPPORTED_MEDIA_TYPE",
      error: "Content-Type deve essere application/json.",
    });
  }

  const contentLengthHeader = request.headers.get("Content-Length");
  if (contentLengthHeader) {
    const declaredSize = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredSize) && declaredSize > MAX_BODY_BYTES) {
      return jsonResponse(request, 413, {
        ok: false,
        code: "PAYLOAD_TOO_LARGE",
        error: "Payload troppo grande (limite 256 KB, upload Base64 non consentiti).",
      });
    }
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return jsonResponse(request, 400, {
      ok: false,
      code: "INVALID_BODY",
      error: "Impossibile leggere il corpo della richiesta.",
    });
  }

  if (new TextEncoder().encode(rawText).byteLength > MAX_BODY_BYTES) {
    return jsonResponse(request, 413, {
      ok: false,
      code: "PAYLOAD_TOO_LARGE",
      error: "Payload troppo grande (limite 256 KB, upload Base64 non consentiti).",
    });
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Body non oggetto");
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse(request, 400, {
      ok: false,
      code: "INVALID_JSON",
      error: "Corpo JSON non valido.",
    });
  }

  const resource = body.resource as GestionaleResource | undefined;
  if (!resource || !ALLOWED_RESOURCES.has(resource)) {
    return jsonResponse(request, 400, {
      ok: false,
      code: "INVALID_RESOURCE",
      error:
        "Campo 'resource' mancante o non valido. Valori ammessi: access_status, preventivi, interventi, impostazioni_utente, device_trials, profile.",
    });
  }

  const userId = normalizeRequiredId(body.userId);
  const deviceId = normalizeRequiredId(body.deviceId);
  const bodyProfiloId = normalizeRequiredId(body.profiloId);
  const rawPayload = body.payload !== undefined ? body.payload : body.data;
  const data =
    rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload)
      ? (rawPayload as Record<string, unknown>)
      : null;

  if (!data && resource !== "access_status") {
    return jsonResponse(request, 400, {
      ok: false,
      code: "MISSING_DATA",
      error: "Campo oggetto 'payload' (o 'data') obbligatorio nella richiesta POST.",
    });
  }

  switch (resource) {
    case "auth": {
      const action = String(data?.action || "").trim();

      if (action === "sso_exchange") {
        const ssoToken = typeof data?.ssoToken === "string" ? data.ssoToken.trim() : "";
        const claims = await verifySsoHandoffToken(ssoToken, ssoSecret);
        if (!claims) {
          return jsonResponse(request, 401, {
            ok: false,
            code: "INVALID_SSO_TOKEN",
            error: "Token di accesso rapido scaduto o non valido. Effettua il login.",
          });
        }

        const existingProfiloRows = await sql`
          SELECT id FROM profile WHERE LOWER(email) = ${claims.email} LIMIT 1
        `;
        const targetUserId = isUuid(existingProfiloRows[0]?.id)
          ? String(existingProfiloRows[0].id)
          : isUuid(claims.sub)
            ? claims.sub
            : crypto.randomUUID();

        // L'accesso SSO dal portale crea/aggiorna il record in `profile` sempre in stato `trial`
        // (mai `active`/`pro`), così l'iscrizione sul portale non sblocca gratuitamente il gestionale.
        const profiloRows = await sql`
          INSERT INTO profile (
            id, email, nome_completo, ragione_sociale, partita_iva, telefono, ruolo, piano_stato, created_at, updated_at
          )
          VALUES (
            ${targetUserId}::uuid,
            ${claims.email},
            ${claims.name},
            ${claims.ragione_sociale || claims.name},
            ${claims.partita_iva},
            ${claims.telefono},
            ${claims.role},
            'trial',
            NOW(),
            NOW()
          )
          ON CONFLICT (id) DO UPDATE SET
            email = EXCLUDED.email,
            nome_completo = COALESCE(EXCLUDED.nome_completo, profile.nome_completo),
            ragione_sociale = COALESCE(EXCLUDED.ragione_sociale, profile.ragione_sociale),
            partita_iva = COALESCE(EXCLUDED.partita_iva, profile.partita_iva),
            telefono = COALESCE(EXCLUDED.telefono, profile.telefono),
            updated_at = NOW()
          RETURNING
            id, email, nome_completo, ragione_sociale, partita_iva,
            telefono, comune, provincia, ruolo, piano_stato,
            piano_scadenza, created_at, updated_at
        `;

        if (deviceId) {
          await sql`
            INSERT INTO device_trials (device_id, user_id, profilo_id, started_at, expires_at, is_active, created_at, updated_at)
            VALUES (${deviceId}, ${targetUserId}, ${targetUserId}::uuid, NOW(), NOW() + INTERVAL '30 days', true, NOW(), NOW())
            ON CONFLICT (device_id) DO UPDATE SET
              user_id = COALESCE(device_trials.user_id, EXCLUDED.user_id),
              profilo_id = COALESCE(device_trials.profilo_id, EXCLUDED.profilo_id),
              is_active = (device_trials.is_active AND device_trials.expires_at > NOW()),
              updated_at = NOW()
          `;
        }

        const access = await evaluateAccessAndPlan(sql, {
          userId: targetUserId,
          deviceId,
          profiloId: targetUserId,
          autoRegisterDeviceTrial: false,
        });
        const sessionToken = authSecret
          ? await signSessionToken(targetUserId, claims.email, authSecret)
          : null;

        return jsonResponse(
          request,
          200,
          {
            ok: true,
            resource,
            item: profiloRows[0],
            access,
            sessionToken,
          },
          sessionToken ? { "Set-Cookie": buildSessionCookieHeader(request, sessionToken) } : undefined
        );
      }

      const rawEmail = normalizeOptionalString(data?.email, 254)?.toLowerCase() || "";
      const rawPassword = typeof data?.password === "string" ? data.password : "";

      if (!rawEmail || !rawEmail.includes("@")) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "INVALID_EMAIL",
          error: "Inserisci un indirizzo email valido.",
        });
      }

      if (action === "register") {
        if (rawPassword.length < 6) {
          return jsonResponse(request, 400, {
            ok: false,
            code: "WEAK_PASSWORD",
            error: "La password deve avere almeno 6 caratteri.",
          });
        }

        await ensureCredentialsTable(sql);
        const existingCreds = await sql`
          SELECT user_id FROM gestionale_credentials WHERE email = ${rawEmail} LIMIT 1
        `;
        if (existingCreds.length > 0) {
          return jsonResponse(request, 409, {
            ok: false,
            code: "EMAIL_EXISTS",
            error: "Questa email è già registrata. Vai su Accedi.",
          });
        }

        const existingProfiloRows = await sql`
          SELECT id FROM profile WHERE LOWER(email) = ${rawEmail} LIMIT 1
        `;
        const targetUserId =
          isUuid(existingProfiloRows[0]?.id)
            ? String(existingProfiloRows[0].id)
            : isUuid(userId)
              ? userId
              : crypto.randomUUID();

        const nomeCompleto = normalizeOptionalString(data?.nome_completo, 160);
        const ragioneSociale = normalizeOptionalString(data?.ragione_sociale, 200);
        const telefono = normalizeOptionalString(data?.telefono, 40);
        const ruolo = data?.ruolo === "privato" ? "privato" : "azienda";

        const profiloRows = await sql`
          INSERT INTO profile (
            id, email, nome_completo, ragione_sociale, telefono, ruolo, piano_stato, created_at, updated_at
          )
          VALUES (
            ${targetUserId}::uuid,
            ${rawEmail},
            ${nomeCompleto},
            ${ragioneSociale},
            ${telefono},
            ${ruolo},
            'trial',
            NOW(),
            NOW()
          )
          ON CONFLICT (id) DO UPDATE SET
            email = EXCLUDED.email,
            nome_completo = COALESCE(EXCLUDED.nome_completo, profile.nome_completo),
            ragione_sociale = COALESCE(EXCLUDED.ragione_sociale, profile.ragione_sociale),
            telefono = COALESCE(EXCLUDED.telefono, profile.telefono),
            updated_at = NOW()
          RETURNING
            id, email, nome_completo, ragione_sociale, partita_iva,
            telefono, comune, provincia, ruolo, piano_stato,
            piano_scadenza, created_at, updated_at
        `;

        const passwordHash = await hashPasswordWebCrypto(rawPassword);
        await sql`
          INSERT INTO gestionale_credentials (user_id, email, password_hash, created_at, updated_at)
          VALUES (${targetUserId}::uuid, ${rawEmail}, ${passwordHash}, NOW(), NOW())
          ON CONFLICT (user_id) DO UPDATE SET
            email = EXCLUDED.email,
            password_hash = EXCLUDED.password_hash,
            updated_at = NOW()
        `;

        if (deviceId) {
          await sql`
            INSERT INTO device_trials (device_id, user_id, profilo_id, started_at, expires_at, is_active, created_at, updated_at)
            VALUES (${deviceId}, ${targetUserId}, ${targetUserId}::uuid, NOW(), NOW() + INTERVAL '30 days', true, NOW(), NOW())
            ON CONFLICT (device_id) DO UPDATE SET
              user_id = COALESCE(device_trials.user_id, EXCLUDED.user_id),
              profilo_id = COALESCE(device_trials.profilo_id, EXCLUDED.profilo_id),
              is_active = (device_trials.is_active AND device_trials.expires_at > NOW()),
              updated_at = NOW()
          `;
        }

        const access = await evaluateAccessAndPlan(sql, {
          userId: targetUserId,
          deviceId,
          profiloId: targetUserId,
          autoRegisterDeviceTrial: false,
        });
        const sessionToken = authSecret
          ? await signSessionToken(targetUserId, rawEmail, authSecret)
          : null;

        return jsonResponse(
          request,
          200,
          {
            ok: true,
            resource,
            item: profiloRows[0],
            access,
            sessionToken,
          },
          sessionToken ? { "Set-Cookie": buildSessionCookieHeader(request, sessionToken) } : undefined
        );
      }

      if (action === "login") {
        if (!rawPassword) {
          return jsonResponse(request, 400, {
            ok: false,
            code: "MISSING_PASSWORD",
            error: "Inserisci la tua password.",
          });
        }

        await ensureCredentialsTable(sql);
        const credRows = await sql`
          SELECT user_id, email, password_hash
          FROM gestionale_credentials
          WHERE email = ${rawEmail}
          LIMIT 1
        `;
        const cred = credRows[0];
        if (!cred || typeof cred.password_hash !== "string") {
          return jsonResponse(request, 401, {
            ok: false,
            code: "INVALID_CREDENTIALS",
            error: "Email o password non validi.",
          });
        }

        const validPwd = await verifyPasswordWebCrypto(rawPassword, cred.password_hash);
        if (!validPwd) {
          return jsonResponse(request, 401, {
            ok: false,
            code: "INVALID_CREDENTIALS",
            error: "Email o password non validi.",
          });
        }

        const targetUserId = String(cred.user_id);
        const profRows = await sql`
          SELECT
            id, email, nome_completo, ragione_sociale, partita_iva,
            telefono, comune, provincia, ruolo, piano_stato,
            piano_scadenza, created_at, updated_at
          FROM profile
          WHERE id = ${targetUserId}::uuid
          LIMIT 1
        `;

        if (deviceId) {
          await sql`
            UPDATE device_trials
            SET
              user_id = COALESCE(user_id, ${targetUserId}),
              profilo_id = COALESCE(profilo_id, ${targetUserId}::uuid),
              is_active = (is_active AND expires_at > NOW()),
              updated_at = NOW()
            WHERE device_id = ${deviceId}
          `;
        }

        const access = await evaluateAccessAndPlan(sql, {
          userId: targetUserId,
          deviceId,
          profiloId: targetUserId,
          autoRegisterDeviceTrial: false,
        });
        const sessionToken = authSecret
          ? await signSessionToken(targetUserId, rawEmail, authSecret)
          : null;

        return jsonResponse(
          request,
          200,
          {
            ok: true,
            resource,
            item: profRows[0] ?? access.profilo,
            access,
            sessionToken,
          },
          sessionToken ? { "Set-Cookie": buildSessionCookieHeader(request, sessionToken) } : undefined
        );
      }

      return jsonResponse(request, 400, {
        ok: false,
        code: "INVALID_AUTH_ACTION",
        error: "Azione auth non valida (usa 'register' o 'login').",
      });
    }

    case "access_status": {
      if (!deviceId && !userId) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "MISSING_IDENTIFIER",
          error: "Specifica 'deviceId' o 'userId' per verificare accesso e prova.",
        });
      }
      if (
        data &&
        ("expires_at" in data ||
          "started_at" in data ||
          "is_active" in data ||
          "trial_days" in data ||
          "trialDays" in data ||
          "duration" in data ||
          "duration_days" in data ||
          "piano_stato" in data ||
          "piano_scadenza" in data)
      ) {
        return jsonResponse(request, 403, {
          ok: false,
          code: "FORBIDDEN_SERVER_MANAGED_FIELD",
          error:
            "Date di prova, durata e stato piano sono gestiti esclusivamente dal server.",
        });
      }
      const access = await evaluateAccessAndPlan(sql, {
        userId,
        deviceId,
        profiloId: bodyProfiloId ?? normalizeRequiredId(data?.profilo_id),
        autoRegisterDeviceTrial: Boolean(deviceId),
      });
      return jsonResponse(request, 200, {
        ok: true,
        resource,
        ...access,
      });
    }

    case "preventivi": {
      if (!userId) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "MISSING_USER_ID",
          error: "Campo obbligatorio 'userId' mancante per preventivi.",
        });
      }
      const authErr = await authorizeUserSession(request, authSecret, userId);
      if (authErr) return authErr;

      const id = isUuid(data!.id) ? data!.id.trim() : null;
      const profiloId = isUuid(data!.profilo_id) ? data!.profilo_id.trim() : bodyProfiloId;
      const access = await evaluateAccessAndPlan(sql, {
        userId,
        deviceId,
        profiloId,
        autoRegisterDeviceTrial: false,
      });
      if (!access.canUseCloud) {
        return accessBlockedResponse(request, access);
      }
      if (data.id !== undefined && data.id !== null && data.id !== "" && !id) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "INVALID_ID",
          error: "Il campo 'data.id' di preventivi deve essere un UUID valido.",
        });
      }

      const { value: datiJson, error: datiErr } = parseJsonObjectField(data.dati_json, "dati_json");
      if (datiErr) {
        return jsonResponse(request, 400, { ok: false, code: "INVALID_DATI_JSON", error: datiErr });
      }

      const numeroPreventivo = normalizeOptionalString(data.numero_preventivo, 64);
      const clienteNome = normalizeOptionalString(data.cliente_nome, 160) || "Cliente Cantiere";
      const clienteContatto = normalizeOptionalString(data.cliente_contatto, 120);
      const titolo = normalizeOptionalString(data.titolo, 300) || "Preventivo";
      const stato = normalizeOptionalString(data.stato, 32) || "Bozza";
      const imponibile = Math.max(0, parseOptionalNumber(data.imponibile, 0));
      const ivaImporto = Math.max(0, parseOptionalNumber(data.iva_importo, 0));
      const totale = Math.max(0, parseOptionalNumber(data.totale, imponibile + ivaImporto));
      const datiJsonStr = JSON.stringify(datiJson);

      const targetId = id ?? crypto.randomUUID();
      const rows = id
        ? await sql`
            INSERT INTO preventivi (
              id,
              profilo_id,
              user_id,
              numero_preventivo,
              cliente_nome,
              cliente_contatto,
              titolo,
              stato,
              imponibile,
              iva_importo,
              totale,
              dati_json,
              created_at,
              updated_at
            )
            VALUES (
              ${targetId}::uuid,
              ${profiloId}::uuid,
              ${userId},
              ${numeroPreventivo},
              ${clienteNome},
              ${clienteContatto},
              ${titolo},
              ${stato},
              ${imponibile},
              ${ivaImporto},
              ${totale},
              ${datiJsonStr}::jsonb,
              NOW(),
              NOW()
            )
            ON CONFLICT (id) DO UPDATE SET
              profilo_id = COALESCE(EXCLUDED.profilo_id, preventivi.profilo_id),
              numero_preventivo = EXCLUDED.numero_preventivo,
              cliente_nome = EXCLUDED.cliente_nome,
              cliente_contatto = EXCLUDED.cliente_contatto,
              titolo = EXCLUDED.titolo,
              stato = EXCLUDED.stato,
              imponibile = EXCLUDED.imponibile,
              iva_importo = EXCLUDED.iva_importo,
              totale = EXCLUDED.totale,
              dati_json = EXCLUDED.dati_json,
              updated_at = NOW()
            WHERE preventivi.user_id = ${userId}
            RETURNING
              id, profilo_id, user_id, numero_preventivo, cliente_nome,
              cliente_contatto, titolo, stato, imponibile, iva_importo,
              totale, dati_json, created_at, updated_at
          `
        : await sql`
            INSERT INTO preventivi (
              id,
              profilo_id,
              user_id,
              numero_preventivo,
              cliente_nome,
              cliente_contatto,
              titolo,
              stato,
              imponibile,
              iva_importo,
              totale,
              dati_json,
              created_at,
              updated_at
            )
            VALUES (
              ${targetId}::uuid,
              ${profiloId}::uuid,
              ${userId},
              ${numeroPreventivo},
              ${clienteNome},
              ${clienteContatto},
              ${titolo},
              ${stato},
              ${imponibile},
              ${ivaImporto},
              ${totale},
              ${datiJsonStr}::jsonb,
              NOW(),
              NOW()
            )
            RETURNING
              id, profilo_id, user_id, numero_preventivo, cliente_nome,
              cliente_contatto, titolo, stato, imponibile, iva_importo,
              totale, dati_json, created_at, updated_at
          `;

      if (rows.length === 0) {
        return jsonResponse(request, 403, {
          ok: false,
          code: "FORBIDDEN_RECORD",
          error: "Impossibile aggiornare il preventivo: UUID associato a un altro utente.",
        });
      }

      return jsonResponse(request, 200, {
        ok: true,
        resource,
        item: rows[0],
      });
    }

    case "interventi": {
      if (!userId) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "MISSING_USER_ID",
          error: "Campo obbligatorio 'userId' mancante per interventi.",
        });
      }
      const authErr = await authorizeUserSession(request, authSecret, userId);
      if (authErr) return authErr;

      const id = isUuid(data!.id) ? data!.id.trim() : null;
      const profiloId = isUuid(data!.profilo_id) ? data!.profilo_id.trim() : bodyProfiloId;
      const access = await evaluateAccessAndPlan(sql, {
        userId,
        deviceId,
        profiloId,
        autoRegisterDeviceTrial: false,
      });
      if (!access.canUseCloud) {
        return accessBlockedResponse(request, access);
      }
      const preventivoId = isUuid(data!.preventivo_id) ? data!.preventivo_id.trim() : null;
      if (data.id !== undefined && data.id !== null && data.id !== "" && !id) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "INVALID_ID",
          error: "Il campo 'data.id' di interventi deve essere un UUID valido.",
        });
      }

      const { urls: fotoUrls, error: fotoErr } = validateFotoUrls(data.foto_urls);
      if (fotoErr) {
        return jsonResponse(request, 400, { ok: false, code: "INVALID_FOTO_URLS", error: fotoErr });
      }

      const titolo = normalizeOptionalString(data.titolo, 240);
      if (!titolo) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "MISSING_TITLE",
          error: "Il campo 'data.titolo' è obbligatorio per interventi.",
        });
      }

      const luogo = normalizeOptionalString(data.luogo, 240);
      const stato = normalizeOptionalString(data.stato, 40) || "pianificato";
      const note = normalizeOptionalString(data.note, 2000);
      const rawDate = normalizeOptionalString(data.data_intervento, 64);
      const dataIntervento =
        rawDate && !Number.isNaN(Date.parse(rawDate)) ? new Date(rawDate).toISOString() : null;
      const fotoUrlsJson = JSON.stringify(fotoUrls);

      const targetId = id ?? crypto.randomUUID();
      const rows = id
        ? await sql`
            INSERT INTO interventi (
              id,
              profilo_id,
              user_id,
              preventivo_id,
              titolo,
              luogo,
              data_intervento,
              stato,
              note,
              foto_urls,
              created_at,
              updated_at
            )
            VALUES (
              ${targetId}::uuid,
              ${profiloId}::uuid,
              ${userId},
              ${preventivoId}::uuid,
              ${titolo},
              ${luogo},
              ${dataIntervento}::timestamptz,
              ${stato},
              ${note},
              ${fotoUrlsJson}::jsonb,
              NOW(),
              NOW()
            )
            ON CONFLICT (id) DO UPDATE SET
              profilo_id = COALESCE(EXCLUDED.profilo_id, interventi.profilo_id),
              preventivo_id = EXCLUDED.preventivo_id,
              titolo = EXCLUDED.titolo,
              luogo = EXCLUDED.luogo,
              data_intervento = EXCLUDED.data_intervento,
              stato = EXCLUDED.stato,
              note = EXCLUDED.note,
              foto_urls = EXCLUDED.foto_urls,
              updated_at = NOW()
            WHERE interventi.user_id = ${userId}
            RETURNING
              id, profilo_id, user_id, preventivo_id, titolo, luogo,
              data_intervento, stato, note, foto_urls, created_at, updated_at
          `
        : await sql`
            INSERT INTO interventi (
              id,
              profilo_id,
              user_id,
              preventivo_id,
              titolo,
              luogo,
              data_intervento,
              stato,
              note,
              foto_urls,
              created_at,
              updated_at
            )
            VALUES (
              ${targetId}::uuid,
              ${profiloId}::uuid,
              ${userId},
              ${preventivoId}::uuid,
              ${titolo},
              ${luogo},
              ${dataIntervento}::timestamptz,
              ${stato},
              ${note},
              ${fotoUrlsJson}::jsonb,
              NOW(),
              NOW()
            )
            RETURNING
              id, profilo_id, user_id, preventivo_id, titolo, luogo,
              data_intervento, stato, note, foto_urls, created_at, updated_at
          `;

      if (rows.length === 0) {
        return jsonResponse(request, 403, {
          ok: false,
          code: "FORBIDDEN_RECORD",
          error: "Impossibile aggiornare l'intervento: UUID associato a un altro utente.",
        });
      }

      return jsonResponse(request, 200, {
        ok: true,
        resource,
        item: rows[0],
      });
    }

    case "impostazioni_utente": {
      if (!userId) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "MISSING_USER_ID",
          error: "Campo obbligatorio 'userId' mancante per impostazioni_utente.",
        });
      }
      const authErr = await authorizeUserSession(request, authSecret, userId);
      if (authErr) return authErr;

      const profiloId = isUuid(data!.profilo_id) ? data!.profilo_id.trim() : bodyProfiloId;
      const access = await evaluateAccessAndPlan(sql, {
        userId,
        deviceId,
        profiloId,
        autoRegisterDeviceTrial: false,
      });
      if (!access.canUseCloud) {
        return accessBlockedResponse(request, access);
      }
      const tariffaOraria = Math.max(0, parseOptionalNumber(data.tariffa_oraria, 35));
      const aliquotaIva = Math.max(0, Math.min(100, parseOptionalNumber(data.aliquota_iva, 22)));
      const prefissoPreventivo = normalizeOptionalString(data.prefisso_preventivo, 24) || "PRV";
      const noteFooter = normalizeOptionalString(data.note_footer, 1000);
      const { value: datiAzienda, error: azErr } = parseJsonObjectField(
        data.dati_azienda_json,
        "dati_azienda_json"
      );
      if (azErr) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "INVALID_DATI_AZIENDA_JSON",
          error: azErr,
        });
      }
      const datiAziendaStr = JSON.stringify(datiAzienda);

      const rows = await sql`
        INSERT INTO impostazioni_utente (
          user_id,
          profilo_id,
          tariffa_oraria,
          aliquota_iva,
          prefisso_preventivo,
          note_footer,
          dati_azienda_json,
          updated_at
        )
        VALUES (
          ${userId},
          ${profiloId}::uuid,
          ${tariffaOraria},
          ${aliquotaIva},
          ${prefissoPreventivo},
          ${noteFooter},
          ${datiAziendaStr}::jsonb,
          NOW()
        )
        ON CONFLICT (user_id) DO UPDATE SET
          profilo_id = COALESCE(EXCLUDED.profilo_id, impostazioni_utente.profilo_id),
          tariffa_oraria = EXCLUDED.tariffa_oraria,
          aliquota_iva = EXCLUDED.aliquota_iva,
          prefisso_preventivo = EXCLUDED.prefisso_preventivo,
          note_footer = EXCLUDED.note_footer,
          dati_azienda_json = EXCLUDED.dati_azienda_json,
          updated_at = NOW()
        RETURNING
          user_id, profilo_id, tariffa_oraria, aliquota_iva,
          prefisso_preventivo, note_footer, dati_azienda_json, updated_at
      `;

      return jsonResponse(request, 200, {
        ok: true,
        resource,
        item: rows[0],
      });
    }

    case "device_trials": {
      if (!deviceId) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "MISSING_DEVICE_ID",
          error: "Campo obbligatorio 'deviceId' mancante per device_trials.",
        });
      }

      if (
        data &&
        ("expires_at" in data ||
          "started_at" in data ||
          "is_active" in data ||
          "trial_days" in data ||
          "trialDays" in data ||
          "duration" in data ||
          "duration_days" in data)
      ) {
        return jsonResponse(request, 403, {
          ok: false,
          code: "FORBIDDEN_TRIAL_OVERRIDE",
          error:
            "Scadenza e stato della prova sono calcolati esclusivamente sul server (NOW() + INTERVAL '30 days').",
        });
      }

      const profiloId = isUuid(data!.profilo_id)
        ? data!.profilo_id.trim()
        : isUuid(bodyProfiloId)
          ? bodyProfiloId
          : null;
      const linkedUserId = normalizeRequiredId(userId ?? data!.user_id);

      // Le date del trial sono sempre calcolate sul server per impedire estensioni lato client.
      const rows = await sql`
        INSERT INTO device_trials (
          device_id,
          user_id,
          profilo_id,
          started_at,
          expires_at,
          is_active,
          created_at,
          updated_at
        )
        VALUES (
          ${deviceId},
          ${linkedUserId},
          ${profiloId}::uuid,
          NOW(),
          NOW() + INTERVAL '30 days',
          true,
          NOW(),
          NOW()
        )
        ON CONFLICT (device_id) DO UPDATE SET
          user_id = COALESCE(device_trials.user_id, EXCLUDED.user_id),
          profilo_id = COALESCE(device_trials.profilo_id, EXCLUDED.profilo_id),
          is_active = (device_trials.is_active AND device_trials.expires_at > NOW()),
          updated_at = NOW()
        RETURNING
          device_id, user_id, profilo_id, started_at,
          expires_at, (expires_at > NOW() AND is_active) AS is_active,
          created_at, updated_at
      `;

      const access = await evaluateAccessAndPlan(sql, {
        userId: linkedUserId,
        deviceId,
        profiloId,
        autoRegisterDeviceTrial: false,
      });

      return jsonResponse(request, 200, {
        ok: true,
        resource,
        item: rows[0],
        access,
      });
    }

    case "profile":
    case "profili": {
      if (!userId || !isUuid(userId)) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "INVALID_USER_ID",
          error: "Campo obbligatorio 'userId' (UUID valido) mancante per profile.",
        });
      }
      const authErr = await authorizeUserSession(request, authSecret, userId);
      if (authErr) return authErr;

      if (
        data &&
        ("piano_stato" in data ||
          "piano_scadenza" in data ||
          "stripe_customer_id" in data ||
          "stripe_subscription_id" in data)
      ) {
        return jsonResponse(request, 403, {
          ok: false,
          code: "FORBIDDEN_PLAN_OVERRIDE",
          error:
            "piano_stato, piano_scadenza e campi Stripe non possono essere impostati o modificati dal client.",
        });
      }

      const email = normalizeOptionalString(data!.email, 254);
      if (!email || !email.includes("@")) {
        return jsonResponse(request, 400, {
          ok: false,
          code: "INVALID_EMAIL",
          error: "Il campo 'email' è obbligatorio e deve essere valido.",
        });
      }

      const nomeCompleto = normalizeOptionalString(data!.nome_completo, 160);
      const ragioneSociale = normalizeOptionalString(data!.ragione_sociale, 200);
      const partitaIva = normalizeOptionalString(data!.partita_iva, 32);
      const telefono = normalizeOptionalString(data!.telefono, 40);
      const comune = normalizeOptionalString(data!.comune, 120);
      const provincia = normalizeOptionalString(data!.provincia, 16);
      const ruolo = data!.ruolo === "privato" ? "privato" : "azienda";

      // Nota sicurezza: piano_stato, piano_scadenza e campi Stripe non sono modificabili dal client.
      const rows = await sql`
        INSERT INTO profile (
          id,
          email,
          nome_completo,
          ragione_sociale,
          partita_iva,
          telefono,
          comune,
          provincia,
          ruolo,
          piano_stato,
          created_at,
          updated_at
        )
        VALUES (
          ${userId}::uuid,
          ${email.toLowerCase()},
          ${nomeCompleto},
          ${ragioneSociale},
          ${partitaIva},
          ${telefono},
          ${comune},
          ${provincia},
          ${ruolo},
          'trial',
          NOW(),
          NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          email = EXCLUDED.email,
          nome_completo = COALESCE(EXCLUDED.nome_completo, profile.nome_completo),
          ragione_sociale = COALESCE(EXCLUDED.ragione_sociale, profile.ragione_sociale),
          partita_iva = COALESCE(EXCLUDED.partita_iva, profile.partita_iva),
          telefono = COALESCE(EXCLUDED.telefono, profile.telefono),
          comune = COALESCE(EXCLUDED.comune, profile.comune),
          provincia = COALESCE(EXCLUDED.provincia, profile.provincia),
          updated_at = NOW()
        RETURNING
          id, email, nome_completo, ragione_sociale, partita_iva,
          telefono, comune, provincia, ruolo, piano_stato,
          piano_scadenza, created_at, updated_at
      `;

      // Collega l'eventuale trial esistente su deviceId al nuovo profilo senza modificare expires_at.
      if (deviceId) {
        await sql`
          UPDATE device_trials
          SET
            user_id = COALESCE(user_id, ${userId}),
            profilo_id = COALESCE(profilo_id, ${userId}::uuid),
            is_active = (is_active AND expires_at > NOW()),
            updated_at = NOW()
          WHERE device_id = ${deviceId}
        `;
      }

      const access = await evaluateAccessAndPlan(sql, {
        userId,
        deviceId,
        profiloId: userId,
        autoRegisterDeviceTrial: false,
      });

      return jsonResponse(request, 200, {
        ok: true,
        resource,
        item: rows[0],
        access,
      });
    }
  }
}
