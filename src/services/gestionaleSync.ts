/**
 * Modulo Local-First + Sincronizzazione su richiesta verso Cloudflare Pages (/api/gestionale) -> Neon Postgres.
 *
 * Principi architetturali:
 * 1. Architettura autonoma Locale + Neon Postgres.
 * 2. localStorage + export/import .json restano la fonte primaria per l'uso offline.
 * 3. Nessun fetch automatico in useEffect o polling: tutte le chiamate cloud partono solo su azione esplicita.
 * 4. Guardia anti-doppio-click / debounce per evitare richieste duplicate.
 */

export type GestionaleResource =
  | "preventivi"
  | "interventi"
  | "impostazioni_utente"
  | "device_trials"
  | "profile"
  | "profili";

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

export interface DeviceTrialResult {
  ok: boolean;
  skipped?: boolean;
  source: "neon" | "local_fallback";
  deviceId: string;
  isActive: boolean;
  daysRemaining: number;
  startedAt: string;
  expiresAt: string;
  message: string;
}

export type CloudSyncOutcome = "idle" | "success" | "error" | "offline";

export interface SyncStatusMeta {
  lastLocalSaveAt: string | null;
  lastCloudSyncAt: string | null;
  lastCloudOutcome: CloudSyncOutcome;
  lastCloudMessage: string;
}

export interface SyncActionResult {
  ok: boolean;
  skipped?: boolean;
  syncedCount?: number;
  pulledCount?: number;
  message: string;
  meta: SyncStatusMeta;
}

export interface LocalBackupPayload {
  schemaVersion: 1;
  exportedAt: string;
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
const LOCAL_TRIAL_FALLBACK_KEY = "casalavoro_neon_trial_fallback_v1";
const SYNC_META_KEY = "casalavoro_sync_meta_v1";

export const SYNC_STATUS_EVENT = "casalavoro-sync-status-updated";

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

// Guardia in memoria anti-doppio-click / debounce per singola operazione
const inFlightOps = new Set<string>();
const lastFinishedAt = new Map<string, number>();
const DEBOUNCE_COOLDOWN_MS = 2000;

function isUuid(value?: string | null): boolean {
  return Boolean(value && UUID_REGEX.test(value.trim()));
}

function nowIso(): string {
  return new Date().toISOString();
}

function emitSyncStatusUpdate(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(SYNC_STATUS_EVENT));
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
        ? "Spazio locale (localStorage) esaurito: esporta un backup .json ed elimina vecchie foto."
        : "Impossibile salvare i dati in locale.",
    };
  }
}

export function getSyncStatusMeta(): SyncStatusMeta {
  return safeReadJson<SyncStatusMeta>(SYNC_META_KEY, {
    lastLocalSaveAt: null,
    lastCloudSyncAt: null,
    lastCloudOutcome: "idle",
    lastCloudMessage: "Nessuna sincronizzazione cloud eseguita",
  });
}

function updateSyncStatusMeta(patch: Partial<SyncStatusMeta>): SyncStatusMeta {
  const current = getSyncStatusMeta();
  const next: SyncStatusMeta = { ...current, ...patch };
  safeWriteJson(SYNC_META_KEY, next);
  emitSyncStatusUpdate();
  return next;
}

export function markLocalSaveTimestamp(): SyncStatusMeta {
  return updateSyncStatusMeta({ lastLocalSaveAt: nowIso() });
}

export function getLocalPreventivi(): LocalPreventivo[] {
  const list = safeReadJson<unknown>(CHATS_KEY, []);
  return Array.isArray(list) ? (list as LocalPreventivo[]) : [];
}

export function saveLocalPreventivi(items: LocalPreventivo[]): { ok: boolean; error?: string } {
  const res = safeWriteJson(CHATS_KEY, items);
  if (res.ok) markLocalSaveTimestamp();
  return res;
}

export function getLocalInterventi(): LocalIntervento[] {
  const list = safeReadJson<unknown>(INTERVENTI_KEY, []);
  return Array.isArray(list) ? (list as LocalIntervento[]) : [];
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

export function getOrCreateLocalDeviceId(): string {
  if (typeof window === "undefined") return "dev_ssr_fallback";
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && existing.trim()) return existing.trim();
    const created =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? `dev_${crypto.randomUUID()}`
        : `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(DEVICE_ID_KEY, created);
    return created;
  } catch {
    return "dev_fallback_device";
  }
}

/**
 * Crea uno snapshot JSON scaricabile di tutti i dati locali (uso offline / backup manuale).
 */
export function buildLocalBackupPayload(): LocalBackupPayload {
  return {
    schemaVersion: 1,
    exportedAt: nowIso(),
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
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 15000);
  }

  return filename;
}

/**
 * Ripristina in localStorage un file di backup .json validato.
 */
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
      message: "Il file selezionato non contiene JSON valido.",
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      restoredPreventivi: 0,
      restoredInterventi: 0,
      message: "Struttura del backup non riconosciuta.",
    };
  }

  const obj = parsed as Partial<LocalBackupPayload>;
  const preventivi = Array.isArray(obj.preventivi) ? obj.preventivi : null;
  const interventi = Array.isArray(obj.interventi) ? obj.interventi : [];

  if (!preventivi) {
    return {
      ok: false,
      restoredPreventivi: 0,
      restoredInterventi: 0,
      message: "Il backup non contiene un elenco preventivi valido.",
    };
  }

  const saveChats = saveLocalPreventivi(preventivi);
  if (!saveChats.ok) {
    return {
      ok: false,
      restoredPreventivi: 0,
      restoredInterventi: 0,
      message: saveChats.error || "Errore nel ripristino preventivi.",
    };
  }

  const saveInterv = saveLocalInterventi(interventi);
  if (!saveInterv.ok) {
    return {
      ok: false,
      restoredPreventivi: preventivi.length,
      restoredInterventi: 0,
      message: saveInterv.error || "Errore nel ripristino interventi.",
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
    restoredPreventivi: preventivi.length,
    restoredInterventi: interventi.length,
    message: `Ripristinati ${preventivi.length} preventivi e ${interventi.length} interventi in locale.`,
  };
}

function tryAcquireSyncGuard(opKey: string): string | null {
  if (inFlightOps.has(opKey)) {
    return "Operazione già in corso: attendi il completamento.";
  }
  const last = lastFinishedAt.get(opKey) || 0;
  if (Date.now() - last < DEBOUNCE_COOLDOWN_MS) {
    return "Attendi un paio di secondi prima di ripetere la sincronizzazione.";
  }
  inFlightOps.add(opKey);
  return null;
}

function releaseSyncGuard(opKey: string): void {
  inFlightOps.delete(opKey);
  lastFinishedAt.set(opKey, Date.now());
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
    throw new Error(
      "Endpoint /api/gestionale non disponibile in questo ambiente (risposta non JSON)."
    );
  }

  const data = (await response.json()) as T & { ok?: boolean; error?: string };
  if (!response.ok || data?.ok === false) {
    throw new Error(data?.error || `Errore server HTTP ${response.status}`);
  }
  return data;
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

function isOfflineBrowser(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export interface SyncCloudOptions {
  userId: string;
  profiloId?: string | null;
}

/**
 * Invia al database Neon (via /api/gestionale) i dati locali correnti.
 * Da invocare SOLO su click/azione esplicita dell'utente.
 */
export async function syncToCloud(options: SyncCloudOptions): Promise<SyncActionResult> {
  const cleanUserId = (options.userId || "").trim();
  if (!cleanUserId) {
    const meta = updateSyncStatusMeta({
      lastCloudOutcome: "error",
      lastCloudMessage: "Utente non identificato per la sincronizzazione cloud.",
    });
    return { ok: false, message: meta.lastCloudMessage, meta };
  }

  if (isOfflineBrowser()) {
    const meta = updateSyncStatusMeta({
      lastCloudOutcome: "offline",
      lastCloudMessage: "Sei offline: i dati restano salvati in locale.",
    });
    return { ok: false, message: meta.lastCloudMessage, meta };
  }

  const guardErr = tryAcquireSyncGuard("syncToCloud");
  if (guardErr) {
    return { ok: false, skipped: true, message: guardErr, meta: getSyncStatusMeta() };
  }

  try {
    const profiloId = isUuid(options.profiloId) ? options.profiloId!.trim() : null;
    const settings = getLocalImpostazioni();
    const localPreventivi = getLocalPreventivi();
    const localInterventi = getLocalInterventi();

    // 1. Sincronizza impostazioni utente
    await callGestionaleApi("POST", {
      body: {
        resource: "impostazioni_utente",
        userId: cleanUserId,
        data: {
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

    // 2. Sincronizza preventivi (aggiornando l'UUID assegnato dal server in localStorage)
    const updatedPreventivi = [...localPreventivi];
    let syncedCount = 0;

    for (let i = 0; i < updatedPreventivi.length; i += 1) {
      const chat = updatedPreventivi[i];
      const { imponibile, ivaImporto, totale } = computePreventivoAmounts(chat);

      const res = await callGestionaleApi<{ item: { id: string } }>("POST", {
        body: {
          resource: "preventivi",
          userId: cleanUserId,
          data: {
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

    if (updatedPreventivi.length > 0) {
      saveLocalPreventivi(updatedPreventivi);
    }

    // 3. Sincronizza interventi (filtrando eventuali URI Base64 non permessi sul DB)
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
          data: {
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

    if (updatedInterventi.length > 0) {
      saveLocalInterventi(updatedInterventi);
    }

    const msg = `Sincronizzati ${localPreventivi.length} preventivi, ${localInterventi.length} interventi e impostazioni su Neon.`;
    const meta = updateSyncStatusMeta({
      lastCloudSyncAt: nowIso(),
      lastCloudOutcome: "success",
      lastCloudMessage: msg,
    });
    return { ok: true, syncedCount, message: msg, meta };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Errore durante la sincronizzazione cloud.";
    const meta = updateSyncStatusMeta({
      lastCloudOutcome: "error",
      lastCloudMessage: msg,
    });
    return { ok: false, message: msg, meta };
  } finally {
    releaseSyncGuard("syncToCloud");
  }
}

/**
 * Scarica da Neon i dati aggiornati ed esegue un merge non distruttivo con localStorage.
 * Da invocare SOLO su azione esplicita dell'utente.
 */
export async function pullFromCloud(options: SyncCloudOptions): Promise<SyncActionResult> {
  const cleanUserId = (options.userId || "").trim();
  if (!cleanUserId) {
    const meta = updateSyncStatusMeta({
      lastCloudOutcome: "error",
      lastCloudMessage: "Utente non identificato per il recupero da cloud.",
    });
    return { ok: false, message: meta.lastCloudMessage, meta };
  }

  if (isOfflineBrowser()) {
    const meta = updateSyncStatusMeta({
      lastCloudOutcome: "offline",
      lastCloudMessage: "Sei offline: impossibile scaricare dal cloud in questo momento.",
    });
    return { ok: false, message: meta.lastCloudMessage, meta };
  }

  const guardErr = tryAcquireSyncGuard("pullFromCloud");
  if (guardErr) {
    return { ok: false, skipped: true, message: guardErr, meta: getSyncStatusMeta() };
  }

  try {
    const [prevRes, intervRes, settingsRes] = await Promise.all([
      callGestionaleApi<{ items: Array<Record<string, unknown>> }>("GET", {
        query: { resource: "preventivi", userId: cleanUserId, limit: "100" },
      }),
      callGestionaleApi<{ items: Array<Record<string, unknown>> }>("GET", {
        query: { resource: "interventi", userId: cleanUserId, limit: "100" },
      }),
      callGestionaleApi<{ item: Record<string, unknown> | null }>("GET", {
        query: { resource: "impostazioni_utente", userId: cleanUserId },
      }),
    ]);

    // Merge non distruttivo preventivi: mantiene eventuali foto Base64 locali e bozze non ancora inviate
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

    // Merge interventi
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

    // Merge impostazioni se presenti sul cloud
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
    const msg = `Scaricati ${prevRes.items?.length || 0} preventivi e ${intervRes.items?.length || 0} interventi dal cloud Neon.`;
    const meta = updateSyncStatusMeta({
      lastCloudSyncAt: nowIso(),
      lastCloudOutcome: "success",
      lastCloudMessage: msg,
    });

    return { ok: true, pulledCount, message: msg, meta };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Errore nel recupero dati da Neon.";
    const meta = updateSyncStatusMeta({
      lastCloudOutcome: "error",
      lastCloudMessage: msg,
    });
    return { ok: false, message: msg, meta };
  } finally {
    releaseSyncGuard("pullFromCloud");
  }
}

/**
 * Registra o verifica il periodo di prova dispositivo su Neon (`device_trials`).
 * Da chiamare solo su azione esplicita dell'utente o verifica manuale (mai in loop).
 */
export async function checkOrRegisterDeviceTrial(options?: {
  deviceId?: string;
  userId?: string | null;
  profiloId?: string | null;
}): Promise<DeviceTrialResult> {
  const deviceId = (options?.deviceId || getOrCreateLocalDeviceId()).trim();

  const buildLocalFallback = (message: string): DeviceTrialResult => {
    const now = Date.now();
    const fallbackDays = 7;
    const stored = safeReadJson<{
      deviceId: string;
      startedAt: string;
      expiresAt: string;
      isActive: boolean;
    } | null>(LOCAL_TRIAL_FALLBACK_KEY, null);

    const record =
      stored && stored.deviceId === deviceId
        ? stored
        : {
            deviceId,
            startedAt: new Date(now).toISOString(),
            expiresAt: new Date(now + fallbackDays * 86_400_000).toISOString(),
            isActive: true,
          };

    safeWriteJson(LOCAL_TRIAL_FALLBACK_KEY, record);
    const remainingMs = new Date(record.expiresAt).getTime() - now;
    const isActive = record.isActive && remainingMs > 0;
    const daysRemaining = isActive ? Math.max(1, Math.ceil(remainingMs / 86_400_000)) : 0;

    return {
      ok: true,
      source: "local_fallback",
      deviceId,
      isActive,
      daysRemaining,
      startedAt: record.startedAt,
      expiresAt: record.expiresAt,
      message,
    };
  };

  if (isOfflineBrowser()) {
    return buildLocalFallback("Modalità offline: stato prova valutato in locale.");
  }

  const guardErr = tryAcquireSyncGuard("deviceTrial");
  if (guardErr) {
    const fallback = buildLocalFallback(guardErr);
    return { ...fallback, skipped: true };
  }

  try {
    const res = await callGestionaleApi<{
      item: {
        device_id: string;
        started_at: string;
        expires_at: string;
        is_active: boolean;
      };
    }>("POST", {
      body: {
        resource: "device_trials",
        deviceId,
        userId: options?.userId || null,
        data: {
          profilo_id: isUuid(options?.profiloId) ? options?.profiloId : null,
        },
      },
    });

    const item = res.item;
    const expiresAt = item?.expires_at || new Date(Date.now() + 7 * 86_400_000).toISOString();
    const startedAt = item?.started_at || nowIso();
    const remainingMs = new Date(expiresAt).getTime() - Date.now();
    const isActive = Boolean(item?.is_active) && remainingMs > 0;
    const daysRemaining = isActive ? Math.max(1, Math.ceil(remainingMs / 86_400_000)) : 0;

    safeWriteJson(LOCAL_TRIAL_FALLBACK_KEY, {
      deviceId,
      startedAt,
      expiresAt,
      isActive,
    });

    return {
      ok: true,
      source: "neon",
      deviceId,
      isActive,
      daysRemaining,
      startedAt,
      expiresAt,
      message: isActive
        ? `Prova dispositivo attiva (${daysRemaining} giorni rimanenti).`
        : "Periodo di prova dispositivo scaduto.",
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : "Verifica cloud non disponibile.";
    return buildLocalFallback(`Fallback locale attivo (${reason})`);
  } finally {
    releaseSyncGuard("deviceTrial");
  }
}
