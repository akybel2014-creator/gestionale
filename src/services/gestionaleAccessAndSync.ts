/**
 * Servizio Local-First + Accesso/Prova + Sync su richiesta verso Neon (/api/gestionale).
 *
 * - Autenticazione e sync gestiti esclusivamente via /api/gestionale (Neon Postgres).
 * - localStorage + esportazione PDF sempre disponibili (anche a prova scaduta).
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
const LOCAL_SESSION_KEY = "casalavoro_local_auth_session_v1";
const LOCAL_VERIFIER_KEY = "casalavoro_local_pwd_verifier_v1";
const SESSION_TOKEN_KEY = "casalavoro_gestionale_session_token_v1";
export const SHOW_PWA_INSTALL_KEY = "casalavoro_show_pwa_install_prompt_v1";

export const ACCESS_SYNC_EVENT = "casalavoro-access-sync-updated";

function getSessionToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(SESSION_TOKEN_KEY);
  } catch {
    return null;
  }
}

function persistSessionToken(token: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (token) {
      window.sessionStorage.setItem(SESSION_TOKEN_KEY, token);
    } else {
      window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
    }
  } catch {
    // Ignora errori storage in navigazione privata restrittiva
  }
}

export function markPostRegistrationInstallEligible(): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(SHOW_PWA_INSTALL_KEY, "1");
    emitAccessSyncUpdate();
  } catch {
    // Ignora errori storage
  }
}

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
        ? "Spazio locale esaurito: esporta subito un backup PDF."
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
      source: cached.source === "neon" ? "neon" : "local_cache",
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

  // Nessuna cache ancora presente: inizializza fallback locale di 30 giorni
  const defaultExpiresAt = new Date(Date.now() + 30 * 86_400_000).toISOString();
  const initial: AccessEvaluation = {
    ok: true,
    source: "local_cache",
    deviceId,
    accessState: "trial_active",
    canUseCloud: true,
    canUseAdvanced: true,
    daysRemaining: 30,
    expiresAt: defaultExpiresAt,
    profilo,
    message: "Modalità Local-First in prova gratuita (30 giorni).",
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

function sanitizeBackupPdfText(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/€/g, "EUR ")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function wrapBackupPdfText(text: string, maxChars: number): string[] {
  const words = (text || "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return ["-"];
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += " " + word;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function formatEurPlain(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return `EUR ${safe.toFixed(2).replace(".", ",")}`;
}

export function generateBackupPdfBlob(): Blob {
  const payload = buildLocalBackupPayload();
  const dateLabel = new Date(payload.exportedAt).toLocaleString("it-IT");

  const pagesOps: string[][] = [[]];
  let currentOps = pagesOps[0];
  let cursorY = 780;

  const ensureSpace = (neededHeight: number) => {
    if (cursorY - neededHeight < 55) {
      currentOps = [];
      pagesOps.push(currentOps);
      cursorY = 785;
    }
  };

  const addText = (x: number, y: number, font: "F1" | "F2", size: number, text: string) => {
    currentOps.push(`BT /${font} ${size} Tf ${x} ${y} Td (${sanitizeBackupPdfText(text)}) Tj ET`);
  };

  const addDivider = () => {
    ensureSpace(14);
    currentOps.push(`0.7 w 0.84 0.87 0.91 RG 48 ${cursorY} m 547 ${cursorY} l S`);
    cursorY -= 16;
  };

  const addHeading = (title: string) => {
    ensureSpace(28);
    currentOps.push("0.12 0.16 0.22 rg");
    addText(48, cursorY, "F2", 12, title);
    cursorY -= 18;
  };

  const addLineText = (text: string, font: "F1" | "F2" = "F1", size = 10, indent = 48) => {
    const wrapped = wrapBackupPdfText(text, size >= 11 ? 78 : 88);
    for (const line of wrapped) {
      ensureSpace(16);
      currentOps.push("0.15 0.18 0.22 rg");
      addText(indent, cursorY, font, size, line);
      cursorY -= 14;
    }
  };

  // Intestazione prima pagina
  currentOps.push("0.12 0.16 0.22 rg 40 735 515 65 re f");
  currentOps.push("1 1 1 rg");
  addText(56, 774, "F2", 18, "CasaLavoroPRO - Backup Dati Gestionale");
  addText(56, 752, "F1", 10, `Esportato il: ${dateLabel}`);
  cursorY = 708;

  // Profilo
  addHeading("PROFILO E IMPRESA");
  const p = payload.profilo;
  if (p) {
    addLineText(`Azienda / Nome: ${p.ragioneSociale || p.nomeCompleto || "-"}`);
    addLineText(`Email: ${p.email || "-"}  |  Telefono: ${p.telefono || "-"}`);
    if (p.partitaIva || p.comune) {
      addLineText(`P.IVA: ${p.partitaIva || "-"}  |  Comune: ${p.comune || "-"} ${p.provincia ? `(${p.provincia})` : ""}`);
    }
  } else {
    addLineText("Nessun profilo aziendale salvato sul dispositivo.");
  }
  cursorY -= 4;
  addDivider();

  // Impostazioni
  addHeading("IMPOSTAZIONI PREDEFINITE");
  const imp = payload.impostazioni;
  addLineText(
    `Tariffa oraria base: ${formatEurPlain(imp.hourlyRate)}/ora  |  IVA predefinita: ${imp.defaultVatId}  |  Bonus: ${imp.defaultBonusId}`
  );
  cursorY -= 4;
  addDivider();

  // Preventivi
  addHeading(`PREVENTIVI SALVATI (${payload.preventivi.length})`);
  if (payload.preventivi.length === 0) {
    addLineText("Nessun preventivo salvato in locale.");
  } else {
    payload.preventivi.forEach((chat, idx) => {
      const { imponibile, ivaImporto, totale } = computePreventivoAmounts(chat);
      ensureSpace(46);
      addLineText(
        `${idx + 1}. ${chat.clientName || "Cliente"} (${chat.clientPhone || "-"}) - Stato: ${chat.status || "Bozza"}`,
        "F2",
        10
      );
      addLineText(`Lavoro: ${chat.description || "-"}`, "F1", 10, 56);
      addLineText(
        `Imponibile: ${formatEurPlain(imponibile)}  |  IVA (${chat.vatOptionId}): ${formatEurPlain(ivaImporto)}  |  Totale: ${formatEurPlain(totale)}  |  Aggiornato: ${chat.updatedAt || "-"}`,
        "F1",
        9,
        56
      );
      cursorY -= 6;
    });
  }
  addDivider();

  // Interventi
  addHeading(`INTERVENTI SALVATI (${payload.interventi.length})`);
  if (payload.interventi.length === 0) {
    addLineText("Nessun intervento salvato in locale.");
  } else {
    payload.interventi.forEach((interv, idx) => {
      ensureSpace(34);
      addLineText(`${idx + 1}. ${interv.titolo} - Stato: ${interv.stato || "pianificato"}`, "F2", 10);
      addLineText(
        `Luogo: ${interv.luogo || "-"}  |  Note: ${interv.note || "-"}`,
        "F1",
        9,
        56
      );
      cursorY -= 6;
    });
  }

  // Costruzione oggetti PDF multi-pagina (%PDF-1.4)
  // 1: Catalog, 2: Pages, 3: F1, 4: F2, poi coppie (Page obj, Content obj)
  const pageCount = pagesOps.length;
  const pageObjIds: number[] = [];
  const objects: string[] = [];

  for (let i = 0; i < pageCount; i += 1) {
    pageObjIds.push(5 + i * 2);
  }

  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>\nendobj\n`
  );
  objects.push("3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");
  objects.push("4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n");

  for (let i = 0; i < pageCount; i += 1) {
    const pageId = 5 + i * 2;
    const contentId = pageId + 1;
    const streamStr = pagesOps[i].join("\n");
    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contentId} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>\nendobj\n`
    );
    objects.push(
      `${contentId} 0 obj\n<< /Length ${streamStr.length} >>\nstream\n${streamStr}\nendstream\nendobj\n`
    );
  }

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;

  return new Blob([pdf], { type: "application/pdf" });
}

/**
 * Esporta e scarica un file PDF leggibile con tutti i dati salvati sul dispositivo.
 */
export function exportLocalBackupPdf(): string {
  const payload = buildLocalBackupPayload();
  const datePart = payload.exportedAt.slice(0, 10);
  const filename = `casalavoropro_backup_${datePart}.pdf`;

  if (typeof document !== "undefined") {
    const blob = generateBackupPdfBlob();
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

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
  };
  const sessionToken = getSessionToken();
  if (sessionToken) {
    headers.Authorization = `Bearer ${sessionToken}`;
  }

  const response = await fetch(url.toString(), {
    method,
    credentials: "include",
    headers,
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
 * interroga /api/gestionale per registrare/verificare `device_trials` e `profile` su Neon.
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
      message: res.reason || "Stato accesso verificato.",
    };

    safeWriteJson(ACCESS_CACHE_KEY, evaluation);
    emitAccessSyncUpdate();
    return evaluation;
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.message
        : "Impossibile verificare lo stato del cloud al momento.";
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
      lastCloudMessage: "Sei offline: i dati restano salvati sul dispositivo e puoi scaricare un backup.",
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

    const localProfilo = getLocalProfilo();
    if (localProfilo && isUuid(localProfilo.id) && localProfilo.email) {
      await callGestionaleApi("POST", {
        body: {
          resource: "profile",
          userId: cleanUserId,
          deviceId,
          profiloId: localProfilo.id,
          payload: {
            email: localProfilo.email,
            nome_completo: localProfilo.nomeCompleto || null,
            ragione_sociale: localProfilo.ragioneSociale || null,
            partita_iva: localProfilo.partitaIva || null,
            telefono: localProfilo.telefono || null,
            comune: localProfilo.comune || null,
            provincia: localProfilo.provincia || null,
            ruolo: localProfilo.ruolo || "azienda",
          },
        },
      });
    }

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

    const msg = `Sincronizzati ${localPreventivi.length} preventivi e ${localInterventi.length} interventi sul cloud.`;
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
      lastCloudMessage: "Sei offline: impossibile raggiungere il cloud al momento.",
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
    const msg = `Caricati ${prevRes.items?.length || 0} preventivi e ${intervRes.items?.length || 0} interventi dal cloud.`;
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
    const msg = err instanceof Error ? err.message : "Errore durante il caricamento dal cloud.";
    const meta = updateSyncStatusMeta({
      lastCloudOutcome: "error",
      lastCloudMessage: msg,
    });
    return { ok: false, message: msg, meta };
  } finally {
    releaseGuard("pullFromCloud");
  }
}

function createValidUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  // Fallback RFC4122 v4 compatibile con il validatore UUID lato server
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Verifica se esiste una sessione locale attiva per l'ingresso nel gestionale Local-First.
 */
export function hasLocalAuthSession(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(LOCAL_SESSION_KEY) === "1" && Boolean(getLocalProfilo()?.email);
  } catch {
    return false;
  }
}

/**
 * Imposta o rimuove la sessione locale mantenendo intatti preventivi, interventi e impostazioni in localStorage.
 */
export function setLocalAuthSession(active: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (active) {
      localStorage.setItem(LOCAL_SESSION_KEY, "1");
    } else {
      persistSessionToken(null);
      localStorage.removeItem(LOCAL_SESSION_KEY);
    }
    emitAccessSyncUpdate();
  } catch {
    // Ignora eventuali errori di storage
  }
}

async function createOfflinePasswordVerifier(email: string, password: string): Promise<string> {
  if (typeof crypto === "undefined" || !crypto.subtle) return "";
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const saltHex = Array.from(saltBytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${saltHex}:${email.toLowerCase()}:${password}`)
  );
  const hashHex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${saltHex}:${hashHex}`;
}

async function verifyOfflinePassword(email: string, password: string): Promise<boolean> {
  if (typeof window === "undefined" || typeof crypto === "undefined" || !crypto.subtle) return false;
  try {
    const raw = localStorage.getItem(LOCAL_VERIFIER_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { email?: string; verifier?: string };
    if (!parsed.email || !parsed.verifier || parsed.email !== email.toLowerCase()) return false;
    const [saltHex, expectedHex] = parsed.verifier.split(":");
    if (!saltHex || !expectedHex) return false;
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${saltHex}:${email.toLowerCase()}:${password}`)
    );
    const actualHex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    return actualHex === expectedHex;
  } catch {
    return false;
  }
}

async function persistOfflineVerifier(email: string, password: string): Promise<void> {
  if (typeof window === "undefined" || !password) return;
  try {
    const verifier = await createOfflinePasswordVerifier(email, password);
    if (verifier) {
      localStorage.setItem(
        LOCAL_VERIFIER_KEY,
        JSON.stringify({ email: email.toLowerCase(), verifier })
      );
    }
  } catch {
    // Ignora eventuali errori storage
  }
}

/**
 * Registrazione e accesso con verifica credenziali su `/api/gestionale` (Neon)
 * e supporto Local-First solo in caso di reale assenza di rete.
 */
export async function registerOrAccessLocalFirstOnDemand(options: {
  mode: "register" | "login";
  email: string;
  password: string;
  companyName?: string;
  formattedPhone?: string;
}): Promise<{ ok: boolean; profilo: LocalProfilo | null; syncedToNeon: boolean; message: string }> {
  const cleanEmail = options.email.trim().toLowerCase();
  const rawPassword = options.password || "";
  const existing = getLocalProfilo();
  const deviceId = getOrCreateDeviceId();

  if (!isOfflineBrowser()) {
    try {
      const candidateId =
        existing && isUuid(existing.id) && existing.email.toLowerCase() === cleanEmail
          ? existing.id
          : createValidUuid();
      const cleanCompany = (
        options.companyName ||
        existing?.ragioneSociale ||
        existing?.nomeCompleto ||
        ""
      ).trim();
      const cleanPhone = (options.formattedPhone || existing?.telefono || "").trim();

      const res = await callGestionaleApi<{
        item?: Record<string, unknown> | null;
        sessionToken?: string | null;
        access?: {
          accessState?: AccessState;
          canUseCloud?: boolean;
          canUseAdvanced?: boolean;
          daysRemaining?: number;
          trial?: { expires_at?: string } | null;
          reason?: string;
        };
      }>("POST", {
        body: {
          resource: "auth",
          userId: candidateId,
          deviceId,
          profiloId: candidateId,
          payload: {
            action: options.mode,
            email: cleanEmail,
            password: rawPassword,
            nome_completo: cleanCompany || cleanEmail.split("@")[0],
            ragione_sociale: cleanCompany || null,
            telefono: cleanPhone || null,
            ruolo: "azienda",
          },
        },
      });

      if (res.sessionToken) {
        persistSessionToken(res.sessionToken);
      }

      const serverProfilo = mapServerProfilo(res.item) ?? {
        ...(existing || {}),
        id: candidateId,
        email: cleanEmail,
        nomeCompleto: cleanCompany || cleanEmail.split("@")[0],
        ragioneSociale: cleanCompany || null,
        telefono: cleanPhone || null,
        ruolo: "azienda",
      };

      saveLocalProfilo(serverProfilo);
      await persistOfflineVerifier(cleanEmail, rawPassword);
      setLocalAuthSession(true);
      markPostRegistrationInstallEligible();

      if (res.access?.accessState) {
        safeWriteJson(ACCESS_CACHE_KEY, {
          ok: true,
          source: "neon",
          deviceId,
          accessState: res.access.accessState,
          canUseCloud: Boolean(res.access.canUseCloud),
          canUseAdvanced: Boolean(res.access.canUseAdvanced),
          daysRemaining: Number(res.access.daysRemaining) || 0,
          expiresAt: res.access.trial?.expires_at ?? null,
          profilo: serverProfilo,
          message: res.access.reason || "Accesso verificato.",
        });
        emitAccessSyncUpdate();
      }

      return {
        ok: true,
        profilo: serverProfilo,
        syncedToNeon: true,
        message:
          options.mode === "register"
            ? "Account creato e collegato al cloud."
            : "Accesso effettuato con successo.",
      };
    } catch (err) {
      if (
        err instanceof GestionaleApiError &&
        (err.status === 400 || err.status === 401 || err.status === 403 || err.status === 409)
      ) {
        return {
          ok: false,
          profilo: null,
          syncedToNeon: false,
          message: err.message,
        };
      }
      // Se /api/gestionale non è raggiungibile (rete assente o server non attivo), prosegue sotto in Local-First
    }
  }

  // Fallback Local-First offline / server non raggiungibile
  if (options.mode === "login") {
    const matchesLocal =
      existing &&
      existing.email.toLowerCase() === cleanEmail &&
      (await verifyOfflinePassword(cleanEmail, rawPassword));
    if (!matchesLocal) {
      return {
        ok: false,
        profilo: null,
        syncedToNeon: false,
        message:
          "Impossibile verificare le credenziali offline su questo dispositivo. Controlla email e password o connettiti a Internet.",
      };
    }
    setLocalAuthSession(true);
    return {
      ok: true,
      profilo: existing,
      syncedToNeon: false,
      message: "Accesso effettuato in modalità offline sul dispositivo.",
    };
  }

  const reuseId =
    existing && isUuid(existing.id) && existing.email.toLowerCase() === cleanEmail
      ? existing.id
      : createValidUuid();
  const cleanCompany = (
    options.companyName ||
    existing?.ragioneSociale ||
    existing?.nomeCompleto ||
    ""
  ).trim();
  const cleanPhone = (options.formattedPhone || existing?.telefono || "").trim();

  const profilo: LocalProfilo = {
    ...(existing || {}),
    id: reuseId,
    email: cleanEmail,
    nomeCompleto: cleanCompany || existing?.nomeCompleto || cleanEmail.split("@")[0],
    ragioneSociale: cleanCompany || existing?.ragioneSociale || null,
    telefono: cleanPhone || existing?.telefono || null,
    ruolo: "azienda",
  };

  saveLocalProfilo(profilo);
  await persistOfflineVerifier(cleanEmail, rawPassword);
  setLocalAuthSession(true);
  markPostRegistrationInstallEligible();

  return {
    ok: true,
    profilo,
    syncedToNeon: false,
    message: isOfflineBrowser()
      ? "Account salvato in locale (modalità offline attiva)."
      : "Account attivato in modalità locale sul dispositivo.",
  };
}

export function extractSsoTokenFromLocation(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const hash = window.location.hash || "";
    if (hash.startsWith("#")) {
      const hashParams = new URLSearchParams(hash.slice(1));
      const hashToken = hashParams.get("sso") || hashParams.get("sso_token");
      if (hashToken && hashToken.trim()) {
        return hashToken.trim();
      }
    }
    const searchParams = new URLSearchParams(window.location.search || "");
    const queryToken = searchParams.get("sso") || searchParams.get("sso_token");
    return queryToken && queryToken.trim() ? queryToken.trim() : null;
  } catch {
    return null;
  }
}

type SsoHandoffResult = {
  ok: boolean;
  profilo?: LocalProfilo | null;
  error?: string;
};

let inFlightSsoHandoff: Promise<SsoHandoffResult> | null = null;

export function consumeSsoHandoffFromUrl(): Promise<SsoHandoffResult> {
  if (inFlightSsoHandoff) {
    return inFlightSsoHandoff;
  }

  if (typeof window === "undefined") {
    return Promise.resolve({ ok: false });
  }

  const ssoToken = extractSsoTokenFromLocation();
  if (!ssoToken) {
    return Promise.resolve({ ok: false });
  }

  // Rimuove il token dall'URL subito dopo la lettura per pulizia e sicurezza
  try {
    const url = new URL(window.location.href);
    if (url.hash) {
      const hashParams = new URLSearchParams(url.hash.slice(1));
      hashParams.delete("sso");
      hashParams.delete("sso_token");
      const nextHash = hashParams.toString();
      url.hash = nextHash ? `#${nextHash}` : "";
    }
    url.searchParams.delete("sso");
    url.searchParams.delete("sso_token");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  } catch {
    // Ignora eventuali errori history.replaceState
  }

  const deviceId = getOrCreateDeviceId();

  inFlightSsoHandoff = (async (): Promise<SsoHandoffResult> => {
    try {
      const res = await callGestionaleApi<{
        item?: Record<string, unknown> | null;
        sessionToken?: string | null;
        access?: {
          accessState?: AccessState;
          canUseCloud?: boolean;
          canUseAdvanced?: boolean;
          daysRemaining?: number;
          trial?: { expires_at?: string } | null;
          reason?: string;
        };
      }>("POST", {
        body: {
          resource: "auth",
          deviceId,
          payload: {
            action: "sso_exchange",
            ssoToken,
          },
        },
      });

      if (res.sessionToken) {
        persistSessionToken(res.sessionToken);
      }

      const serverProfilo = mapServerProfilo(res.item);
      if (serverProfilo) {
        saveLocalProfilo(serverProfilo);
      }

      setLocalAuthSession(true);
      markPostRegistrationInstallEligible();

      if (res.access?.accessState) {
        safeWriteJson(ACCESS_CACHE_KEY, {
          ok: true,
          source: "neon",
          deviceId,
          accessState: res.access.accessState,
          canUseCloud: Boolean(res.access.canUseCloud),
          canUseAdvanced: Boolean(res.access.canUseAdvanced),
          daysRemaining: Number(res.access.daysRemaining) || 0,
          expiresAt: res.access.trial?.expires_at ?? null,
          profilo: serverProfilo ?? getLocalProfilo(),
          message: res.access.reason || "Accesso SSO verificato.",
        });
      }

      emitAccessSyncUpdate();
      return { ok: true, profilo: serverProfilo ?? getLocalProfilo() };
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Impossibile completare l'accesso automatico SSO.";
      return { ok: false, error: msg };
    } finally {
      inFlightSsoHandoff = null;
    }
  })();

  return inFlightSsoHandoff;
}



