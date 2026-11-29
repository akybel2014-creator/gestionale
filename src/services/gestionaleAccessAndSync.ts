/**
 * Servizio Local-First + Accesso/Prova + Sync su richiesta verso Neon (/api/gestionale).
 *
 * - Nessuna chiamata o import di Supabase.
 * - localStorage + esportazione/importazione .json sempre disponibili (anche a prova scaduta).
 * - Tutte le chiamate a /api/gestionale partono esclusivamente su azione esplicita dell'utente
 *   (mai dentro useEffect automatici o polling), protette da guardia anti-doppio-click.
 */

export type AccessState =
  | "trial_active"
  | "needs_registration"
  | "needs_subscription"
  | "active";

export type LocalVatOptionId = "22" | "10" | "4" | "forfettario_0" | "reverse_0";
export type LocalBonusOptionId = "none" | "casa_50" | "eco_65" | "barriere_75" | "altri_36";
export type LocalQuoteStatus = "Letto" | "Inviato" | "Bozza";

export interface LocalPreventivo {
  id: string;
  clientName: string;
  clientPhone: string;
  description: string;
  amount: number;
  vatOptionId: LocalVatOptionId;
  bonusOptionId: LocalBonusOptionId;
  photoDataUrl?: string;
  status: LocalQuoteStatus;
  updatedAt: string;
  numeroPreventivo?: string;
}

export interface LocalIntervento {
  id: string;
  preventivoId?: string | null;
  titolo: string;
  luogo?: string | null;
  dataIntervento?: string | null;
  stato: string;
  note?: string | null;
  fotoUrls?: string[];
  updatedAt: string;
}

export interface LocalImpostazioni {
  hourlyRate: number;
  defaultVatId: LocalVatOptionId;
  defaultBonusId: LocalBonusOptionId;
  prefissoPreventivo?: string;
  noteFooter?: string;
  datiAzienda?: Record<string, unknown>;
}

export interface LocalProfilo {
  id: string;
  email: string;
  nomeCompleto?: string | null;
  ragioneSociale?: string | null;
  partitaIva?: string | null;
  telefono?: string | null;
  comune?: string | null;
  provincia?: string | null;
  ruolo?: "azienda" | "privato";
  pianoStato?: string | null;
  pianoScadenza?: string | null;
}

export interface AccessEvaluation {
  ok: boolean;
  skipped?: boolean;
  source: "neon" | "local_cache";
  deviceId: string;
  accessState: AccessState;
  canUseCloud: boolean;
  canUseAdvanced: boolean;
  daysRemaining: number;
  expiresAt: string | null;
  profilo: LocalProfilo | null;
  message: string;
}

export type CloudSyncOutcome = "idle" | "success" | "blocked" | "error" | "offline";

export interface SyncStatusMeta {
  lastLocalSaveAt: string | null;
  lastCloudSyncAt: string | null;
  lastCloudOutcome: CloudSyncOutcome;
  lastCloudMessage: string;
}

export interface SyncActionResult {
  ok: boolean;
  skipped?: boolean;
  blocked?: boolean;
  accessState?: AccessState;
  syncedCount?: number;
  pulledCount?: number;
  message: string;
  meta: SyncStatusMeta;
}

export interface LocalBackupPayload {
  schemaVersion: 1;
  exportedAt: string;
  deviceId: string;
  preventivi: LocalPreventivo[];
  interventi: LocalIntervento[];
  impostazioni: LocalImpostazioni;
  profilo: LocalProfilo | null;
}

const API_ENDPOINT = "/api/gestionale";
const CHATS_KEY = "casalavoro_pocket_chats_v2";
const SETTINGS_KEY = "casalavoro_pocket_settings_v2";
const INTERVENTI_KEY = "casalavoro_interventi_v1";
const PROFILO_KEY = "casalavoro_profilo_v1";
const DEVICE_ID_KEY = "casalavoro_fallback_device_id_v1";
const ACCESS_CACHE_KEY = "casalavoro_neon_access_cache_v1";
const SYNC_META_KEY = "casalavoro_sync_meta_v1";

export const ACCESS_SYNC_EVENT = "casalavoro-access-sync-updated";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const VAT_RATE_MAP: Record<LocalVatOptionId, number> = {
  "22": 22,
  "10": 10,
  "4": 4,
  forfettario_0: 0,
  reverse_0: 0,
};

const DEFAULT_IMPOSTAZIONI: LocalImpostazioni = {
  hourlyRate: 35,
  defaultVatId: "22",
  defaultBonusId: "none",
  prefissoPreventivo: "PRV",
};

const inFlightOps = new Set<string>();
const lastFinishedAt = new Map<string, number>();
const DEBOUNCE_COOLDOWN_MS = 2000;

function isUuid(value?: string | null): boolean {
  return Boolean(value && UUID_REGEX.test(value.trim()));
}

function nowIso(): string {
  return new Date().toISOString();
}

function emitAccessSyncUpdate(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(ACCESS_SYNC_EVENT));
  }
}

function safeReadJson<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteJson(key: string, value: unknown): { ok: boolean; error?: string } {
  if (typeof window === "undefined") {
    return { ok: false, error: "localStorage non disponibile." };
  }
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return { ok: true };
  } catch (err) {
    const isQuota =
      err instanceof DOMException &&
      (err.name === "QuotaExceededError" || err.name === "NS_ERROR_DOM_QUOTA_REACHED");
    return {
      ok: false,
      error: isQuota
        ? "Spazio locale esaurito: esporta subito un backup .json."
        : "Impossibile salvare i dati in locale.",
    };
  }
}

export function getOrCreateDeviceId(): string {
  if (typeof window === "undefined") return "dev_ssr_fallback";
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && existing.trim()) return existing.trim();
    const generated =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? `dev_${crypto.randomUUID()}`
        : `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(DEVICE_ID_KEY, generated);
    return generated;
  } catch {
    return "dev_fallback_device";
  }
}

export function getSyncStatusMeta(): SyncStatusMeta {
  return safeReadJson<SyncStatusMeta>(SYNC_META_KEY, {
    lastLocalSaveAt: null,
    lastCloudSyncAt: null,
    lastCloudOutcome: "idle",
    lastCloudMessage: "Archivio locale attivo (nessun sync cloud ancora eseguito)",
  });
}

function updateSyncStatusMeta(patch: Partial<SyncStatusMeta>): SyncStatusMeta {
  const next: SyncStatusMeta = { ...getSyncStatusMeta(), ...patch };
  safeWriteJson(SYNC_META_KEY, next);
  emitAccessSyncUpdate();
  return next;
}

export function markLocalSaveTimestamp(): SyncStatusMeta {
  return updateSyncStatusMeta({ lastLocalSaveAt: nowIso() });
}

export function getLocalPreventivi(): LocalPreventivo[] {
  const data = safeReadJson<unknown>(CHATS_KEY, []);
  return Array.isArray(data) ? (data as LocalPreventivo[]) : [];
}

export function saveLocalPreventivi(items: LocalPreventivo[]): { ok: boolean; error?: string } {
  const res = safeWriteJson(CHATS_KEY, items);
  if (res.ok) markLocalSaveTimestamp();
  return res;
}

export function getLocalInterventi(): LocalIntervento[] {
  const data = safeReadJson<unknown>(INTERVENTI_KEY, []);
  return Array.isArray(data) ? (data as LocalIntervento[]) : [];
}

export function saveLocalInterventi(items: LocalIntervento[]): { ok: boolean; error?: string } {
  const res = safeWriteJson(INTERVENTI_KEY, items);
  if (res.ok) markLocalSaveTimestamp();
  return res;
}

export function getLocalImpostazioni(): LocalImpostazioni {
  const raw = safeReadJson<Partial<LocalImpostazioni>>(SETTINGS_KEY, DEFAULT_IMPOSTAZIONI);
  return {
    hourlyRate:
      typeof raw.hourlyRate === "number" && Number.isFinite(raw.hourlyRate)
        ? raw.hourlyRate
        : DEFAULT_IMPOSTAZIONI.hourlyRate,
    defaultVatId: raw.defaultVatId || DEFAULT_IMPOSTAZIONI.defaultVatId,
    defaultBonusId: raw.defaultBonusId || DEFAULT_IMPOSTAZIONI.defaultBonusId,
    prefissoPreventivo: raw.prefissoPreventivo || DEFAULT_IMPOSTAZIONI.prefissoPreventivo,
    noteFooter: raw.noteFooter,
    datiAzienda: raw.datiAzienda,
  };
}

export function saveLocalImpostazioni(settings: LocalImpostazioni): { ok: boolean; error?: string } {
  const res = safeWriteJson(SETTINGS_KEY, settings);
  if (res.ok) markLocalSaveTimestamp();
  return res;
}

export function getLocalProfilo(): LocalProfilo | null {
  return safeReadJson<LocalProfilo | null>(PROFILO_KEY, null);
}

export function saveLocalProfilo(profilo: LocalProfilo | null): { ok: boolean; error?: string } {
  const res = safeWriteJson(PROFILO_KEY, profilo);
  if (res.ok) markLocalSaveTimestamp();
  return res;
}

function mapServerProfilo(raw: Record<string, unknown> | null | undefined): LocalProfilo | null {
  if (!raw || !raw.id) return null;
  return {
    id: String(raw.id),
    email: String(raw.email || ""),
    nomeCompleto: typeof raw.nome_completo === "string" ? raw.nome_completo : null,
    ragioneSociale: typeof raw.ragione_sociale === "string" ? raw.ragione_sociale : null,
    partitaIva: typeof raw.partita_iva === "string" ? raw.partita_iva : null,
    telefono: typeof raw.telefono === "string" ? raw.telefono : null,
    comune: typeof raw.comune === "string" ? raw.comune : null,
    provincia: typeof raw.provincia === "string" ? raw.provincia : null,
    ruolo: raw.ruolo === "privato" ? "privato" : "azienda",
    pianoStato: typeof raw.piano_stato === "string" ? raw.piano_stato : null,
    pianoScadenza: typeof raw.piano_scadenza === "string" ? raw.piano_scadenza : null,
  };
}

/**
 * Legge solo la cache locale dell'ultimo stato di accesso (zero chiamate di rete).
 */
export function getCachedAccessEvaluation(): AccessEvaluation {
  const deviceId = getOrCreateDeviceId();
  const cached = safeReadJson<Partial<AccessEvaluation> | null>(ACCESS_CACHE_KEY, null);
  const profilo = getLocalProfilo();

  if (cached && cached.deviceId === deviceId && cached.accessState) {
    // Verifica localmente se la scadenza salvata è nel frattempo trascorsa
    const expMs = cached.expiresAt ? Date.parse(cached.expiresAt) : Number.NaN;
    if (
      cached.accessState === "trial_active" &&
      Number.isFinite(expMs) &&
      expMs <= Date.now()
    ) {
      const expiredState: AccessState = profilo ? "needs_subscription" : "needs_registration";
      return {
        ok: true,
        source: "local_cache",
        deviceId,
        accessState: expiredState,
        canUseCloud: false,
        canUseAdvanced: false,
        daysRemaining: 0,
        expiresAt: cached.expiresAt ?? null,
        profilo,
        message:
          expiredState === "needs_subscription"
            ? "Prova scaduta: attiva l'abbonamento completo (sito + gestionale)."
            : "Prova scaduta: registrati su CasaLavoroPRO per continuare.",
      };
    }

    const daysRemaining =
      cached.accessState === "trial_active" && Number.isFinite(expMs)
        ? Math.max(1, Math.ceil((expMs - Date.now()) / 86_400_000))
        : 0;

    return {
      ok: true,
      source: "local_cache",
      deviceId,
      accessState: cached.accessState,
      canUseCloud: cached.accessState === "active" || cached.accessState === "trial_active",
      canUseAdvanced: cached.accessState === "active" || cached.accessState === "trial_active",
      daysRemaining,
      expiresAt: cached.expiresAt ?? null,
      profilo: cached.profilo ?? profilo,
      message: cached.message || "Stato letto dalla cache locale.",
    };
  }

  // Nessuna cache ancora presente: inizializza fallback locale di 7 giorni
  const defaultExpiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const initial: AccessEvaluation = {
    ok: true,
    source: "local_cache",
    deviceId,
    accessState: "trial_active",
    canUseCloud: true,
    canUseAdvanced: true,
    daysRemaining: 7,
    expiresAt: defaultExpiresAt,
    profilo,
    message: "Modalità Local-First in prova gratuita (7 giorni).",
  };
  safeWriteJson(ACCESS_CACHE_KEY, initial);
  return initial;
}

/**
 * Backup JSON sempre disponibile (anche quando la prova è scaduta).
 */
export function buildLocalBackupPayload(): LocalBackupPayload {
  return {
    schemaVersion: 1,
    exportedAt: nowIso(),
    deviceId: getOrCreateDeviceId(),
    preventivi: getLocalPreventivi(),
    interventi: getLocalInterventi(),
    impostazioni: getLocalImpostazioni(),
    profilo: getLocalProfilo(),
  };
}

export function exportLocalBackupJson(): string {
  const payload = buildLocalBackupPayload();
  const datePart = payload.exportedAt.slice(0, 10);
  const filename = `casalavoropro_backup_${datePart}.json`;

  if (typeof document !== "undefined") {
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    window.setTimeout(() => URL.revokeObjectURL(url), 15000);
  }

  return filename;
}

export function importLocalBackupJson(rawJsonText: string): {
  ok: boolean;
  restoredPreventivi: number;
  restoredInterventi: number;
  message: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJsonText);
  } catch {
    return {
      ok: false,
      restoredPreventivi: 0,
      restoredInterventi: 0,
      message: "Il file selezionato non è un JSON valido.",
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      restoredPreventivi: 0,
      restoredInterventi: 0,
      message: "Formato backup non riconosciuto.",
    };
  }

  const obj = parsed as Partial<LocalBackupPayload>;
  if (!Array.isArray(obj.preventivi)) {
    return {
      ok: false,
      restoredPreventivi: 0,
      restoredInterventi: 0,
      message: "Il backup non contiene una lista preventivi valida.",
    };
  }

  const interventi = Array.isArray(obj.interventi) ? obj.interventi : [];
  const pRes = saveLocalPreventivi(obj.preventivi);
  if (!pRes.ok) {
    return {
      ok: false,
      restoredPreventivi: 0,
      restoredInterventi: 0,
      message: pRes.error || "Errore durante il ripristino preventivi.",
    };
  }

  const iRes = saveLocalInterventi(interventi);
  if (!iRes.ok) {
    return {
      ok: false,
      restoredPreventivi: obj.preventivi.length,
      restoredInterventi: 0,
      message: iRes.error || "Errore durante il ripristino interventi.",
    };
  }

  if (obj.impostazioni && typeof obj.impostazioni === "object") {
    saveLocalImpostazioni({
      ...getLocalImpostazioni(),
      ...obj.impostazioni,
    });
  }
  if (obj.profilo && typeof obj.profilo === "object") {
    saveLocalProfilo(obj.profilo);
  }

  markLocalSaveTimestamp();
  return {
    ok: true,
    restoredPreventivi: obj.preventivi.length,
    restoredInterventi: interventi.length,
    message: `Ripristinati ${obj.preventivi.length} preventivi e ${interventi.length} interventi in locale.`,
  };
}

function tryAcquireGuard(opKey: string): string | null {
  if (inFlightOps.has(opKey)) {
    return "Operazione già in corso: attendi il completamento.";
  }
  const last = lastFinishedAt.get(opKey) || 0;
  if (Date.now() - last < DEBOUNCE_COOLDOWN_MS) {
    return "Attendi qualche secondo prima di ripetere la richiesta.";
  }
  inFlightOps.add(opKey);
  return null;
}

function releaseGuard(opKey: string): void {
  inFlightOps.delete(opKey);
  lastFinishedAt.set(opKey, Date.now());
}

class GestionaleApiError extends Error {
  status: number;
  code?: string;
  accessState?: AccessState;

  constructor(message: string, status: number, code?: string, accessState?: AccessState) {
    super(message);
    this.status = status;
    this.code = code;
    this.accessState = accessState;
  }
}

async function callGestionaleApi<T>(
  method: "GET" | "POST",
  options: {
    query?: Record<string, string>;
    body?: Record<string, unknown>;
  }
): Promise<T> {
  const url = new URL(
    API_ENDPOINT,
    typeof window !== "undefined" ? window.location.origin : "http://localhost:3000"
  );

  if (method === "GET" && options.query) {
    for (const [k, v] of Object.entries(options.query)) {
      if (v) url.searchParams.set(k, v);
    }
  }

  const response = await fetch(url.toString(), {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Requested-With": "XMLHttpRequest",
    },
    body: method === "POST" ? JSON.stringify(options.body || {}) : undefined,
  });

  const contentType = response.headers.get("Content-Type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new GestionaleApiError(
      "Endpoint /api/gestionale non disponibile in questo ambiente (risposta non JSON).",
      response.status || 503
    );
  }

  const data = (await response.json()) as T & {
    ok?: boolean;
    error?: string;
    code?: string;
    accessState?: AccessState;
  };

  if (!response.ok || data?.ok === false) {
    throw new GestionaleApiError(
      data?.error || `Errore server HTTP ${response.status}`,
      response.status,
      data?.code,
      data?.accessState
    );
  }

  return data;
}

function isOfflineBrowser(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/**
 * Controllo su richiesta (es. click su bottone Account/Sync o apertura pannello):
 * interroga /api/gestionale per registrare/verificare `device_trials` e `profili` su Neon.
 * Mai invocato in loop o useEffect automatici.
 */
export async function verifyAccessAndTrialOnDemand(options?: {
  userId?: string | null;
  profiloId?: string | null;
}): Promise<AccessEvaluation> {
  const deviceId = getOrCreateDeviceId();
  const cached = getCachedAccessEvaluation();

  if (isOfflineBrowser()) {
    return {
      ...cached,
      source: "local_cache",
      message: "Modalità offline: controllo cloud rinviato, dati locali disponibili.",
    };
  }

  const guardErr = tryAcquireGuard("accessStatus");
  if (guardErr) {
    return { ...cached, skipped: true, message: guardErr };
  }

  try {
    const localProfilo = getLocalProfilo();
    const effectiveUserId = options?.userId ?? localProfilo?.id ?? null;
    const effectiveProfiloId = options?.profiloId ?? localProfilo?.id ?? null;

    const res = await callGestionaleApi<{
      accessState: AccessState;
      canUseCloud: boolean;
      canUseAdvanced: boolean;
      daysRemaining: number;
      trial?: { expires_at?: string } | null;
      profilo?: Record<string, unknown> | null;
      reason?: string;
    }>("POST", {
      body: {
        resource: "access_status",
        deviceId,
        userId: effectiveUserId,
        profiloId: effectiveProfiloId,
        payload: {},
      },
    });

    const mappedProfilo = mapServerProfilo(res.profilo);
    if (mappedProfilo) {
      saveLocalProfilo(mappedProfilo);
    }

    const evaluation: AccessEvaluation = {
      ok: true,
      source: "neon",
      deviceId,
      accessState: res.accessState,
      canUseCloud: Boolean(res.canUseCloud),
      canUseAdvanced: Boolean(res.canUseAdvanced),
      daysRemaining: Number(res.daysRemaining) || 0,
      expiresAt: res.trial?.expires_at ?? null,
      profilo: mappedProfilo ?? getLocalProfilo(),
      message: res.reason || "Stato accesso verificato su Neon.",
    };

    safeWriteJson(ACCESS_CACHE_KEY, evaluation);
    emitAccessSyncUpdate();
    return evaluation;
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.message
        : "Impossibile verificare lo stato cloud su Neon.";
    return {
      ...cached,
      ok: false,
      source: "local_cache",
      message: msg,
    };
  } finally {
    releaseGuard("accessStatus");
  }
}

export interface SyncRequestOptions {
  userId: string;
  profiloId?: string | null;
}

function sanitizePreventivoDatiJson(chat: LocalPreventivo): Record<string, unknown> {
  const hasRemotePhoto =
    typeof chat.photoDataUrl === "string" &&
    (chat.photoDataUrl.startsWith("https://") ||
      chat.photoDataUrl.startsWith("http://") ||
      chat.photoDataUrl.startsWith("/"));

  return {
    localId: chat.id,
    vatOptionId: chat.vatOptionId,
    bonusOptionId: chat.bonusOptionId,
    updatedAtLabel: chat.updatedAt,
    photoUrl: hasRemotePhoto ? chat.photoDataUrl : null,
    hasLocalPhoto: Boolean(chat.photoDataUrl && !hasRemotePhoto),
  };
}

function computePreventivoAmounts(chat: LocalPreventivo) {
  const imponibile = Number.isFinite(chat.amount) && chat.amount > 0 ? chat.amount : 0;
  const rate = VAT_RATE_MAP[chat.vatOptionId] ?? 22;
  const ivaImporto = Math.round(imponibile * (rate / 100) * 100) / 100;
  const totale = Math.round((imponibile + ivaImporto) * 100) / 100;
  return { imponibile, ivaImporto, totale };
}

function vatRateToId(rawRate: unknown): LocalVatOptionId {
  const n = Number(rawRate);
  if (n === 10) return "10";
  if (n === 4) return "4";
  if (n === 0) return "forfettario_0";
  return "22";
}

/**
 * Sincronizza verso Neon solo su click esplicito dell'utente.
 * Se la prova è scaduta e non c'è abbonamento attivo, blocca il cloud lasciando intatto localStorage + export .json.
 */
export async function syncToCloud(options: SyncRequestOptions): Promise<SyncActionResult> {
  const cleanUserId = (options.userId || "").trim();
  const deviceId = getOrCreateDeviceId();

  if (!cleanUserId) {
    const cached = getCachedAccessEvaluation();
    const blockedState: AccessState =
      cached.accessState === "trial_active" ? "needs_registration" : cached.accessState;
    const meta = updateSyncStatusMeta({
      lastCloudOutcome: "blocked",
      lastCloudMessage:
        "Registrati su CasaLavoroPRO per sincronizzare i preventivi sul cloud.",
    });
    return { ok: false, blocked: true, accessState: blockedState, message: meta.lastCloudMessage, meta };
  }

  if (isOfflineBrowser()) {
    const meta = updateSyncStatusMeta({
      lastCloudOutcome: "offline",
      lastCloudMessage: "Sei offline: i dati restano salvati in locale ed esportabili in .json.",
    });
    return { ok: false, message: meta.lastCloudMessage, meta };
  }

  const guardErr = tryAcquireGuard("syncToCloud");
  if (guardErr) {
    return { ok: false, skipped: true, message: guardErr, meta: getSyncStatusMeta() };
  }

  try {
    const profiloId = isUuid(options.profiloId) ? options.profiloId!.trim() : null;
    const settings = getLocalImpostazioni();
    const localPreventivi = getLocalPreventivi();
    const localInterventi = getLocalInterventi();

    await callGestionaleApi("POST", {
      body: {
        resource: "impostazioni_utente",
        userId: cleanUserId,
        deviceId,
        profiloId,
        payload: {
          profilo_id: profiloId,
          tariffa_oraria: settings.hourlyRate,
          aliquota_iva: VAT_RATE_MAP[settings.defaultVatId] ?? 22,
          prefisso_preventivo: settings.prefissoPreventivo || "PRV",
          note_footer: settings.noteFooter || null,
          dati_azienda_json: {
            defaultVatId: settings.defaultVatId,
            defaultBonusId: settings.defaultBonusId,
            ...(settings.datiAzienda || {}),
          },
        },
      },
    });

    const updatedPreventivi = [...localPreventivi];
    let syncedCount = 0;

    for (let i = 0; i < updatedPreventivi.length; i += 1) {
      const chat = updatedPreventivi[i];
      const { imponibile, ivaImporto, totale } = computePreventivoAmounts(chat);
      const res = await callGestionaleApi<{ item: { id: string } }>("POST", {
        body: {
          resource: "preventivi",
          userId: cleanUserId,
          deviceId,
          profiloId,
          payload: {
            id: isUuid(chat.id) ? chat.id : undefined,
            profilo_id: profiloId,
            numero_preventivo: chat.numeroPreventivo || null,
            cliente_nome: chat.clientName || "Cliente Cantiere",
            cliente_contatto: chat.clientPhone || null,
            titolo: chat.description || "Preventivo",
            stato: chat.status || "Bozza",
            imponibile,
            iva_importo: ivaImporto,
            totale,
            dati_json: sanitizePreventivoDatiJson(chat),
          },
        },
      });
      if (res.item?.id && res.item.id !== chat.id) {
        updatedPreventivi[i] = { ...chat, id: res.item.id };
      }
      syncedCount += 1;
    }
    if (updatedPreventivi.length > 0) saveLocalPreventivi(updatedPreventivi);

    const updatedInterventi = [...localInterventi];
    for (let i = 0; i < updatedInterventi.length; i += 1) {
      const interv = updatedInterventi[i];
      const safeFotoUrls = (interv.fotoUrls || []).filter(
        (u) => u.startsWith("https://") || u.startsWith("http://") || u.startsWith("/")
      );
      const res = await callGestionaleApi<{ item: { id: string } }>("POST", {
        body: {
          resource: "interventi",
          userId: cleanUserId,
          deviceId,
          profiloId,
          payload: {
            id: isUuid(interv.id) ? interv.id : undefined,
            profilo_id: profiloId,
            preventivo_id: isUuid(interv.preventivoId) ? interv.preventivoId : null,
            titolo: interv.titolo,
            luogo: interv.luogo || null,
            data_intervento: interv.dataIntervento || null,
            stato: interv.stato || "pianificato",
            note: interv.note || null,
            foto_urls: safeFotoUrls,
          },
        },
      });
      if (res.item?.id && res.item.id !== interv.id) {
        updatedInterventi[i] = { ...interv, id: res.item.id };
      }
      syncedCount += 1;
    }
    if (updatedInterventi.length > 0) saveLocalInterventi(updatedInterventi);

    const msg = `Sincronizzati ${localPreventivi.length} preventivi e ${localInterventi.length} interventi su Neon.`;
    const meta = updateSyncStatusMeta({
      lastCloudSyncAt: nowIso(),
      lastCloudOutcome: "success",
      lastCloudMessage: msg,
    });
    return { ok: true, syncedCount, message: msg, meta };
  } catch (err) {
    if (err instanceof GestionaleApiError && err.code === "ACCESS_BLOCKED") {
      const blockedState = err.accessState || "needs_subscription";
      safeWriteJson(ACCESS_CACHE_KEY, {
        ...getCachedAccessEvaluation(),
        accessState: blockedState,
        canUseCloud: false,
        canUseAdvanced: false,
        message: err.message,
      });
      const meta = updateSyncStatusMeta({
        lastCloudOutcome: "blocked",
        lastCloudMessage: err.message,
      });
      return {
        ok: false,
        blocked: true,
        accessState: blockedState,
        message: err.message,
        meta,
      };
    }

    const msg = err instanceof Error ? err.message : "Errore durante la sincronizzazione cloud.";
    const meta = updateSyncStatusMeta({
      lastCloudOutcome: "error",
      lastCloudMessage: msg,
    });
    return { ok: false, message: msg, meta };
  } finally {
    releaseGuard("syncToCloud");
  }
}

/**
 * Recupera i dati da Neon e li fonde in modo non distruttivo con localStorage.
 */
export async function pullFromCloud(options: SyncRequestOptions): Promise<SyncActionResult> {
  const cleanUserId = (options.userId || "").trim();
  const deviceId = getOrCreateDeviceId();

  if (!cleanUserId) {
    const cached = getCachedAccessEvaluation();
    const blockedState: AccessState =
      cached.accessState === "needs_subscription" ? "needs_subscription" : "needs_registration";
    const meta = updateSyncStatusMeta({
      lastCloudOutcome: "blocked",
      lastCloudMessage: "Registrati su CasaLavoroPRO per recuperare i dati dal cloud.",
    });
    return { ok: false, blocked: true, accessState: blockedState, message: meta.lastCloudMessage, meta };
  }

  if (isOfflineBrowser()) {
    const meta = updateSyncStatusMeta({
      lastCloudOutcome: "offline",
      lastCloudMessage: "Sei offline: impossibile contattare Neon.",
    });
    return { ok: false, message: meta.lastCloudMessage, meta };
  }

  const guardErr = tryAcquireGuard("pullFromCloud");
  if (guardErr) {
    return { ok: false, skipped: true, message: guardErr, meta: getSyncStatusMeta() };
  }

  try {
    const profiloId = isUuid(options.profiloId) ? options.profiloId!.trim() : "";
    const [prevRes, intervRes, settingsRes] = await Promise.all([
      callGestionaleApi<{ items: Array<Record<string, unknown>> }>("GET", {
        query: { resource: "preventivi", userId: cleanUserId, deviceId, profiloId, limit: "100" },
      }),
      callGestionaleApi<{ items: Array<Record<string, unknown>> }>("GET", {
        query: { resource: "interventi", userId: cleanUserId, deviceId, profiloId, limit: "100" },
      }),
      callGestionaleApi<{ item: Record<string, unknown> | null }>("GET", {
        query: { resource: "impostazioni_utente", userId: cleanUserId, deviceId, profiloId },
      }),
    ]);

    const localPreventivi = getLocalPreventivi();
    const localById = new Map(localPreventivi.map((c) => [c.id, c]));
    const seenIds = new Set<string>();

    const mergedPreventivi: LocalPreventivo[] = (prevRes.items || []).map((row) => {
      const id = String(row.id);
      const datiJson =
        row.dati_json && typeof row.dati_json === "object"
          ? (row.dati_json as Record<string, unknown>)
          : {};
      const localMatch =
        localById.get(id) ||
        (typeof datiJson.localId === "string" ? localById.get(datiJson.localId) : undefined);

      seenIds.add(id);
      if (localMatch?.id) seenIds.add(localMatch.id);

      const statusRaw = String(row.stato || "Bozza");
      const status: LocalQuoteStatus =
        statusRaw === "Letto" || statusRaw === "Inviato" ? statusRaw : "Bozza";

      return {
        id,
        clientName: String(row.cliente_nome || "Cliente Cantiere"),
        clientPhone: String(row.cliente_contatto || "+39 "),
        description: String(row.titolo || ""),
        amount: Number(row.imponibile) || 0,
        vatOptionId: (datiJson.vatOptionId as LocalVatOptionId) || "22",
        bonusOptionId: (datiJson.bonusOptionId as LocalBonusOptionId) || "none",
        photoDataUrl:
          typeof datiJson.photoUrl === "string" && datiJson.photoUrl
            ? datiJson.photoUrl
            : localMatch?.photoDataUrl,
        status,
        updatedAt:
          typeof datiJson.updatedAtLabel === "string" && datiJson.updatedAtLabel
            ? datiJson.updatedAtLabel
            : new Date(String(row.updated_at || nowIso())).toLocaleString("it-IT"),
        numeroPreventivo:
          typeof row.numero_preventivo === "string" ? row.numero_preventivo : undefined,
      };
    });

    for (const localItem of localPreventivi) {
      if (!seenIds.has(localItem.id) && !isUuid(localItem.id)) {
        mergedPreventivi.push(localItem);
      }
    }
    saveLocalPreventivi(mergedPreventivi);

    const localInterventi = getLocalInterventi();
    const seenInterv = new Set<string>();
    const mergedInterventi: LocalIntervento[] = (intervRes.items || []).map((row) => {
      const id = String(row.id);
      seenInterv.add(id);
      return {
        id,
        preventivoId: typeof row.preventivo_id === "string" ? row.preventivo_id : null,
        titolo: String(row.titolo || ""),
        luogo: typeof row.luogo === "string" ? row.luogo : null,
        dataIntervento:
          typeof row.data_intervento === "string" ? row.data_intervento : null,
        stato: String(row.stato || "pianificato"),
        note: typeof row.note === "string" ? row.note : null,
        fotoUrls: Array.isArray(row.foto_urls) ? (row.foto_urls as string[]) : [],
        updatedAt: String(row.updated_at || nowIso()),
      };
    });
    for (const localItem of localInterventi) {
      if (!seenInterv.has(localItem.id) && !isUuid(localItem.id)) {
        mergedInterventi.push(localItem);
      }
    }
    saveLocalInterventi(mergedInterventi);

    if (settingsRes.item) {
      const s = settingsRes.item;
      const azJson =
        s.dati_azienda_json && typeof s.dati_azienda_json === "object"
          ? (s.dati_azienda_json as Record<string, unknown>)
          : {};
      const current = getLocalImpostazioni();
      saveLocalImpostazioni({
        ...current,
        hourlyRate: Number(s.tariffa_oraria) || current.hourlyRate,
        defaultVatId:
          (azJson.defaultVatId as LocalVatOptionId) || vatRateToId(s.aliquota_iva),
        defaultBonusId:
          (azJson.defaultBonusId as LocalBonusOptionId) || current.defaultBonusId,
        prefissoPreventivo:
          typeof s.prefisso_preventivo === "string"
            ? s.prefisso_preventivo
            : current.prefissoPreventivo,
        noteFooter: typeof s.note_footer === "string" ? s.note_footer : current.noteFooter,
        datiAzienda: azJson,
      });
    }

    const pulledCount = (prevRes.items?.length || 0) + (intervRes.items?.length || 0);
    const msg = `Recuperati ${prevRes.items?.length || 0} preventivi e ${intervRes.items?.length || 0} interventi dal cloud Neon.`;
    const meta = updateSyncStatusMeta({
      lastCloudSyncAt: nowIso(),
      lastCloudOutcome: "success",
      lastCloudMessage: msg,
    });
    return { ok: true, pulledCount, message: msg, meta };
  } catch (err) {
    if (err instanceof GestionaleApiError && err.code === "ACCESS_BLOCKED") {
      const blockedState = err.accessState || "needs_subscription";
      safeWriteJson(ACCESS_CACHE_KEY, {
        ...getCachedAccessEvaluation(),
        accessState: blockedState,
        canUseCloud: false,
        canUseAdvanced: false,
        message: err.message,
      });
      const meta = updateSyncStatusMeta({
        lastCloudOutcome: "blocked",
        lastCloudMessage: err.message,
      });
      return { ok: false, blocked: true, accessState: blockedState, message: err.message, meta };
    }
    const msg = err instanceof Error ? err.message : "Errore durante il recupero da Neon.";
    const meta = updateSyncStatusMeta({
      lastCloudOutcome: "error",
      lastCloudMessage: msg,
    });
    return { ok: false, message: msg, meta };
  } finally {
    releaseGuard("pullFromCloud");
  }
}
