import React, { useState } from "react";
import { Link } from "react-router-dom";
import {
  Building2,
  Cloud,
  CloudDownload,
  CloudUpload,
  Download,
  FileText,
  Lock,
  RefreshCw,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import {
  exportLocalBackupJson,
  getCachedAccessEvaluation,
  getLocalImpostazioni,
  getLocalInterventi,
  getLocalPreventivi,
  getLocalProfilo,
  getSyncStatusMeta,
  pullFromCloud,
  saveLocalImpostazioni,
  saveLocalProfilo,
  setLocalAuthSession,
  syncToCloud,
  verifyAccessAndTrialOnDemand,
  type AccessEvaluation,
  type AccessState,
  type LocalProfilo,
  type SyncStatusMeta,
} from "@/services/gestionaleAccessAndSync";
import StitchShell from "./StitchShell";
import { useTrialSession } from "./TrialGuard";
import {
  BONUS_OPTIONS,
  VAT_OPTIONS,
  getBonusOption,
  getPocketSettings,
  getVatOption,
  savePocketSettings,
  type BonusOptionId,
  type VatOptionId,
} from "./pocketStore";

const ETICHETTE_STATO: Record<AccessState, string> = {
  trial_active: "Prova attiva",
  needs_registration: "Registrazione richiesta",
  needs_subscription: "Abbonamento richiesto",
  active: "Abbonamento attivo",
};

function ensureProfileUuid(existingId?: string | null): string {
  if (
    existingId &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      existingId.trim()
    )
  ) {
    return existingId.trim();
  }
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export default function ListiniIvaPage() {
  const { trial, isSubscribed, requireActiveTrial, openPaywall } = useTrialSession();
  const isReadOnly = trial.isExpired;
  const initial = getPocketSettings();
  const initialImp = getLocalImpostazioni();
  const initialProfilo = getLocalProfilo();

  const [hourlyRate, setHourlyRate] = useState<string>(String(initial.hourlyRate));
  const [defaultVatId, setDefaultVatId] = useState<VatOptionId>(initial.defaultVatId);
  const [defaultBonusId, setDefaultBonusId] = useState<BonusOptionId>(initial.defaultBonusId);
  const [prefissoPreventivo, setPrefissoPreventivo] = useState<string>(
    initialImp.prefissoPreventivo || "PRV"
  );
  const [noteFooter, setNoteFooter] = useState<string>(initialImp.noteFooter || "");

  // Dati impresa modificabili per intestazione PDF e sincronizzazione profilo
  const [ragioneSociale, setRagioneSociale] = useState<string>(
    initialProfilo?.ragioneSociale || initialProfilo?.nomeCompleto || ""
  );
  const [partitaIva, setPartitaIva] = useState<string>(initialProfilo?.partitaIva || "");
  const [telefono, setTelefono] = useState<string>(initialProfilo?.telefono || "");
  const [emailAzienda, setEmailAzienda] = useState<string>(initialProfilo?.email || "");
  const [comune, setComune] = useState<string>(initialProfilo?.comune || "");
  const [provincia, setProvincia] = useState<string>(initialProfilo?.provincia || "");

  const [savedNotice, setSavedNotice] = useState(false);

  // Stato locale account e sincronizzazione su richiesta (nessun ciclo automatico)
  const [accessEval, setAccessEval] = useState<AccessEvaluation>(() =>
    getCachedAccessEvaluation()
  );
  const [syncMeta, setSyncMeta] = useState<SyncStatusMeta>(() => getSyncStatusMeta());
  const [profilo, setProfilo] = useState(() => getLocalProfilo());
  const [cloudBusy, setCloudBusy] = useState<null | "verify" | "push" | "pull">(null);
  const [actionNotice, setActionNotice] = useState<{
    tone: "ok" | "warn";
    text: string;
  } | null>(null);

  const numericRate = Number(hourlyRate.replace(",", "."));
  const safeRate = Number.isFinite(numericRate) && numericRate >= 5 ? numericRate : 35;
  const selectedVat = getVatOption(defaultVatId);
  const selectedBonus = getBonusOption(defaultBonusId);

  const localCounts = {
    preventivi: getLocalPreventivi().length,
    interventi: getLocalInterventi().length,
  };

  const refreshLocalSnapshot = () => {
    setAccessEval(getCachedAccessEvaluation());
    setSyncMeta(getSyncStatusMeta());
    const nextProfilo = getLocalProfilo();
    setProfilo(nextProfilo);
    if (nextProfilo) {
      setRagioneSociale(nextProfilo.ragioneSociale || nextProfilo.nomeCompleto || "");
      setPartitaIva(nextProfilo.partitaIva || "");
      setTelefono(nextProfilo.telefono || "");
      setEmailAzienda(nextProfilo.email || "");
      setComune(nextProfilo.comune || "");
      setProvincia(nextProfilo.provincia || "");
    }
  };

  const adjustRate = (delta: number) => {
    if (!requireActiveTrial()) return;
    const next = Math.max(5, Math.round((safeRate + delta) * 100) / 100);
    setHourlyRate(String(next));
  };

  const persistBusinessProfileLocally = (): LocalProfilo | null => {
    const cleanEmail = emailAzienda.trim().toLowerCase() || profilo?.email || "";
    const cleanCompany = ragioneSociale.trim();
    if (!cleanEmail && !cleanCompany && !profilo) {
      return null;
    }
    const nextProfilo: LocalProfilo = {
      ...(profilo || {}),
      id: ensureProfileUuid(profilo?.id),
      email: cleanEmail,
      nomeCompleto: cleanCompany || profilo?.nomeCompleto || null,
      ragioneSociale: cleanCompany || null,
      partitaIva: partitaIva.trim() || null,
      telefono: telefono.trim() || null,
      comune: comune.trim() || null,
      provincia: provincia.trim().toUpperCase().slice(0, 4) || null,
      ruolo: profilo?.ruolo || "azienda",
    };
    saveLocalProfilo(nextProfilo);
    setProfilo(nextProfilo);
    return nextProfilo;
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!requireActiveTrial()) return;

    const saved = savePocketSettings({
      hourlyRate: safeRate,
      defaultVatId,
      defaultBonusId,
    });
    const cleanPrefix = (prefissoPreventivo || "PRV").trim().toUpperCase().slice(0, 12) || "PRV";
    const cleanFooter = noteFooter.trim();

    const currentImp = getLocalImpostazioni();
    saveLocalImpostazioni({
      ...currentImp,
      hourlyRate: saved.hourlyRate,
      defaultVatId: saved.defaultVatId,
      defaultBonusId: saved.defaultBonusId,
      prefissoPreventivo: cleanPrefix,
      noteFooter: cleanFooter || undefined,
    });

    persistBusinessProfileLocally();

    setHourlyRate(String(saved.hourlyRate));
    setPrefissoPreventivo(cleanPrefix);
    setNoteFooter(cleanFooter);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3000);
  };

  const handleSaveCompanyProfile = () => {
    if (!requireActiveTrial()) return;
    const savedProfilo = persistBusinessProfileLocally();
    if (!savedProfilo) {
      setActionNotice({
        tone: "warn",
        text: "Inserisci almeno il nome ditta o l'email prima di salvare.",
      });
      return;
    }
    refreshLocalSnapshot();
    setActionNotice({
      tone: "ok",
      text: "Dati impresa salvati sul dispositivo e pronti per l'intestazione PDF.",
    });
  };

  // Verifica stato prova e profilo su /api/gestionale solo su clic
  const handleVerifyOnDemand = async () => {
    if (cloudBusy) return;
    setCloudBusy("verify");
    setActionNotice(null);
    try {
      const next = await verifyAccessAndTrialOnDemand({
        userId: profilo?.id ?? null,
        profiloId: profilo?.id ?? null,
      });
      refreshLocalSnapshot();
      setActionNotice({
        tone: next.ok ? "ok" : "warn",
        text: next.message,
      });
    } finally {
      setCloudBusy(null);
    }
  };

  const handlePushToCloud = async () => {
    if (!requireActiveTrial()) return;
    if (cloudBusy) return;
    setCloudBusy("push");
    setActionNotice(null);
    try {
      const updatedProfilo = persistBusinessProfileLocally() || profilo;
      const res = await syncToCloud({
        userId: updatedProfilo?.id || "",
        profiloId: updatedProfilo?.id ?? null,
      });
      refreshLocalSnapshot();
      setActionNotice({
        tone: res.ok ? "ok" : "warn",
        text: res.message,
      });
    } finally {
      setCloudBusy(null);
    }
  };

  const handlePullFromCloud = async () => {
    if (!requireActiveTrial()) return;
    if (cloudBusy) return;
    setCloudBusy("pull");
    setActionNotice(null);
    try {
      const res = await pullFromCloud({
        userId: profilo?.id || "",
        profiloId: profilo?.id ?? null,
      });
      refreshLocalSnapshot();
      const updatedSettings = getPocketSettings();
      const updatedImp = getLocalImpostazioni();
      setHourlyRate(String(updatedSettings.hourlyRate));
      setDefaultVatId(updatedSettings.defaultVatId);
      setDefaultBonusId(updatedSettings.defaultBonusId);
      setPrefissoPreventivo(updatedImp.prefissoPreventivo || "PRV");
      setNoteFooter(updatedImp.noteFooter || "");
      setActionNotice({
        tone: res.ok ? "ok" : "warn",
        text: res.message,
      });
    } finally {
      setCloudBusy(null);
    }
  };

  const handleExportBackup = () => {
    const filename = exportLocalBackupJson();
    setActionNotice({
      tone: "ok",
      text: `File di backup scaricato: ${filename}`,
    });
  };

  const badgeStatusText = isSubscribed
    ? "Abbonamento attivo"
    : trial.isExpired
      ? "Prova scaduta"
      : `${ETICHETTE_STATO[accessEval.accessState]} · ${trial.daysRemaining} giorni rimasti`;

  return (
    <StitchShell title="Listini & IVA" activeTab="listini" showFourTabs allowReadOnlyMode>
      <div className="w-full max-w-xl lg:max-w-6xl mx-auto pb-8 grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
        {/* Colonna Sinistra: Tariffa Base, Impostazioni Fiscali e Personalizzazione PDF */}
        <form onSubmit={handleSave} className="lg:col-span-6 flex flex-col gap-5">
          <section className="bg-surface-card rounded-2xl p-5 shadow-sm border border-border-slate/80 flex flex-col gap-5">
            <div>
              <h2 className="font-headline-sm text-headline-sm text-on-surface font-bold">
                Tariffa Base &amp; Impostazioni Fiscali
              </h2>
              <p className="font-body-sm text-body-sm text-text-muted mt-0.5">
                Valori predefiniti usati nei nuovi preventivi.
              </p>
            </div>

            {/* Costo Orario Base */}
            <div className="flex flex-col gap-2">
              <label
                htmlFor="hourly-rate-input"
                className="font-label-md text-label-md text-on-surface font-semibold"
              >
                Costo orario base (€/ora)
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isReadOnly}
                  aria-label="Diminuisci di 1 euro"
                  onClick={() => adjustRate(-1)}
                  className="w-12 h-12 rounded-xl bg-surface-container-low hover:bg-surface-container text-on-surface font-headline-md text-xl font-bold flex items-center justify-center active:scale-95 transition-transform shrink-0 disabled:opacity-60 cursor-pointer"
                >
                  -
                </button>
                <div className="relative flex-1 flex items-center">
                  <span className="absolute left-3.5 font-headline-sm text-headline-sm text-text-muted font-bold pointer-events-none">
                    €
                  </span>
                  <input
                    id="hourly-rate-input"
                    type="text"
                    inputMode="decimal"
                    disabled={isReadOnly}
                    value={hourlyRate}
                    onChange={(e) => setHourlyRate(e.target.value)}
                    className="w-full h-12 pl-8 pr-12 rounded-xl bg-surface-container-low border border-border-slate font-numeric-currency-md text-[22px] font-bold tabular-nums text-on-surface text-center focus:outline-none focus:ring-2 focus:ring-secondary-container/40 focus:border-secondary-container disabled:opacity-65"
                  />
                  <span className="absolute right-3.5 font-label-sm text-label-sm text-text-muted pointer-events-none">
                    /ora
                  </span>
                </div>
                <button
                  type="button"
                  disabled={isReadOnly}
                  aria-label="Aumenta di 1 euro"
                  onClick={() => adjustRate(1)}
                  className="w-12 h-12 rounded-xl bg-surface-container-low hover:bg-surface-container text-on-surface font-headline-md text-xl font-bold flex items-center justify-center active:scale-95 transition-transform shrink-0 disabled:opacity-60 cursor-pointer"
                >
                  +
                </button>
              </div>
            </div>

            {/* Aliquota IVA predefinita */}
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="default-vat-select"
                className="font-label-md text-label-md text-on-surface font-semibold"
              >
                Aliquota IVA predefinita
              </label>
              <select
                id="default-vat-select"
                disabled={isReadOnly}
                value={defaultVatId}
                onChange={(e) => setDefaultVatId(e.target.value as VatOptionId)}
                className="w-full h-12 px-3.5 rounded-xl bg-surface-container-low border border-border-slate font-body-md text-body-md font-semibold text-on-surface focus:outline-none focus:ring-2 focus:ring-secondary-container/40 focus:border-secondary-container disabled:opacity-65"
              >
                {VAT_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="font-body-sm text-body-sm text-text-muted px-0.5">
                {selectedVat.description}
              </p>
            </div>

            {/* Detrazione Fiscale predefinita */}
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="default-bonus-select"
                className="font-label-md text-label-md text-on-surface font-semibold"
              >
                Detrazione Fiscale / Bonus predefinito
              </label>
              <select
                id="default-bonus-select"
                disabled={isReadOnly}
                value={defaultBonusId}
                onChange={(e) => setDefaultBonusId(e.target.value as BonusOptionId)}
                className="w-full h-12 px-3.5 rounded-xl bg-surface-container-low border border-border-slate font-body-md text-body-md font-semibold text-on-surface focus:outline-none focus:ring-2 focus:ring-secondary-container/40 focus:border-secondary-container disabled:opacity-65"
              >
                {BONUS_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="font-body-sm text-body-sm text-text-muted px-0.5">
                {selectedBonus.description}
              </p>
            </div>

            {/* Personalizzazione Preventivi e PDF */}
            <div className="pt-3 border-t border-border-slate/80 flex flex-col gap-4">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-secondary-container shrink-0" />
                <h3 className="font-label-md text-label-md text-on-surface font-bold">
                  Personalizzazione Preventivi &amp; PDF
                </h3>
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="quote-prefix-input"
                  className="font-label-sm text-label-sm text-on-surface font-semibold"
                >
                  Prefisso numerazione preventivi
                </label>
                <input
                  id="quote-prefix-input"
                  type="text"
                  maxLength={12}
                  disabled={isReadOnly}
                  value={prefissoPreventivo}
                  onChange={(e) => setPrefissoPreventivo(e.target.value.toUpperCase())}
                  placeholder="Es. PRV"
                  className="w-full h-11 px-3.5 rounded-xl bg-surface-container-low border border-border-slate font-body-md text-body-md font-semibold text-on-surface placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-secondary-container/40 focus:border-secondary-container disabled:opacity-65"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="pdf-footer-note-input"
                  className="font-label-sm text-label-sm text-on-surface font-semibold"
                >
                  Nota a piè di pagina sul PDF (opzionale)
                </label>
                <textarea
                  id="pdf-footer-note-input"
                  rows={2}
                  maxLength={180}
                  disabled={isReadOnly}
                  value={noteFooter}
                  onChange={(e) => setNoteFooter(e.target.value)}
                  placeholder="Es. Validità preventivo 30 giorni · Pagamento bonifico bancario a fine lavori."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-border-slate font-body-sm text-body-sm text-on-surface placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-secondary-container/40 focus:border-secondary-container resize-none disabled:opacity-65"
                />
              </div>
            </div>
          </section>

          {isReadOnly ? (
            <button
              type="button"
              id="btn-save-rates"
              onClick={openPaywall}
              className="w-full h-14 bg-secondary-container hover:opacity-95 text-on-secondary rounded-2xl font-headline-sm text-headline-sm font-bold flex items-center justify-center gap-2 shadow-md cursor-pointer"
            >
              <span className="material-symbols-outlined text-xl">lock</span>
              <span>Attiva Abbonamento per Modificare</span>
            </button>
          ) : (
            <button
              type="submit"
              id="btn-save-rates"
              className="w-full h-14 bg-secondary-container hover:opacity-95 active:scale-[0.98] transition-all text-on-secondary rounded-2xl font-headline-sm text-headline-sm font-bold flex items-center justify-center gap-2 shadow-md cursor-pointer"
            >
              <span className="material-symbols-outlined text-xl">check</span>
              <span>Salva Impostazioni</span>
            </button>
          )}

          {savedNotice && (
            <div className="bg-primary-container text-on-primary px-4 py-3 rounded-xl shadow-md flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-status-success text-xl">
                  check_circle
                </span>
                <span className="font-label-md text-label-md">Impostazioni salvate!</span>
              </div>
              <Link
                to="/preventivo"
                className="font-label-md text-label-md text-secondary-fixed font-semibold hover:underline whitespace-nowrap"
              >
                Vai al Preventivo →
              </Link>
            </div>
          )}
        </form>

        {/* Colonna Destra: Dati Impresa, Profilo, Sincronizzazione Cloud e Backup Locale Dati */}
        <section className="lg:col-span-6 flex flex-col gap-5">
          <div className="bg-surface-card rounded-2xl p-5 shadow-sm border border-border-slate/80 flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-headline-sm text-headline-sm text-on-surface font-bold flex items-center gap-2">
                  <UserCheck className="w-5 h-5 text-secondary-container shrink-0" />
                  <span>Profilo, Cloud e Backup</span>
                </h2>
                <p className="font-body-sm text-body-sm text-text-muted mt-0.5">
                  I tuoi dati restano sempre al sicuro su questo dispositivo e sul tuo account cloud.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLocalAuthSession(false)}
                className="min-h-[36px] px-3 rounded-xl bg-surface-container-low hover:bg-surface-container border border-border-slate font-label-sm text-label-sm font-semibold text-on-surface shrink-0 cursor-pointer"
              >
                Schermata Accesso
              </button>
            </div>

            {/* Riepilogo profilo e stato abbonamento / prova */}
            <div className="rounded-xl bg-surface-container-low border border-border-slate p-3.5 flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-label-md text-label-md font-bold text-on-surface">
                  {profilo?.ragioneSociale || profilo?.nomeCompleto || "Profilo Locale"}
                </span>
                <div className="flex items-center gap-2">
                  <span className="font-label-sm text-[11px] font-bold px-2.5 py-0.5 rounded-lg bg-primary-container text-on-primary">
                    {badgeStatusText}
                  </span>
                  <button
                    type="button"
                    id="account-verify-status-btn"
                    disabled={cloudBusy !== null}
                    onClick={handleVerifyOnDemand}
                    title="Aggiorna stato account"
                    className="w-7 h-7 rounded-lg bg-surface-card hover:bg-surface-container border border-border-slate text-on-surface-variant hover:text-primary flex items-center justify-center disabled:opacity-60 cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${cloudBusy === "verify" ? "animate-spin" : ""}`}
                    />
                  </button>
                </div>
              </div>
              <p className="font-body-sm text-body-sm text-on-surface-variant">
                {profilo?.email || "Nessuna email impostata"}
                {profilo?.telefono ? ` · ${profilo.telefono}` : ""}
              </p>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-body-sm text-[12px] text-text-muted">
                  Archivio salvato: {localCounts.preventivi} preventivi, {localCounts.interventi}{" "}
                  interventi · {syncMeta.lastCloudMessage}
                </p>
                {!isSubscribed && (
                  <button
                    type="button"
                    onClick={openPaywall}
                    className="font-label-sm text-[12px] font-bold text-secondary-container hover:underline cursor-pointer shrink-0"
                  >
                    Attiva Piano →
                  </button>
                )}
              </div>
            </div>

            {/* Dati Impresa modificabili per intestazione PDF */}
            <div className="flex flex-col gap-3 pt-2 border-t border-border-slate/80">
              <div className="flex items-center justify-between gap-2">
                <span className="font-label-sm text-label-sm font-bold text-on-surface flex items-center gap-1.5">
                  <Building2 className="w-4 h-4 text-secondary-container shrink-0" />
                  <span>Dati Impresa (usati nei PDF)</span>
                </span>
                {!isReadOnly && (
                  <button
                    type="button"
                    id="save-company-profile-btn"
                    onClick={handleSaveCompanyProfile}
                    className="min-h-[32px] px-3 rounded-lg bg-surface-container-low hover:bg-surface-container border border-border-slate font-label-sm text-[12px] font-semibold text-on-surface cursor-pointer"
                  >
                    Salva dati impresa
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="flex flex-col gap-1 sm:col-span-2">
                  <label htmlFor="company-name-input" className="font-label-sm text-[12px] text-text-muted">
                    Nome o Ragione Sociale
                  </label>
                  <input
                    id="company-name-input"
                    type="text"
                    disabled={isReadOnly}
                    value={ragioneSociale}
                    onChange={(e) => setRagioneSociale(e.target.value)}
                    placeholder="Es. Mario Rossi Termoidraulica"
                    className="w-full h-10 px-3 rounded-xl bg-surface-container-low border border-border-slate font-body-sm text-body-sm text-on-surface placeholder:text-text-muted focus:outline-none focus:border-secondary-container disabled:opacity-65"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="company-piva-input" className="font-label-sm text-[12px] text-text-muted">
                    Partita IVA / C.F.
                  </label>
                  <input
                    id="company-piva-input"
                    type="text"
                    disabled={isReadOnly}
                    value={partitaIva}
                    onChange={(e) => setPartitaIva(e.target.value.toUpperCase())}
                    placeholder="IT01234567890"
                    className="w-full h-10 px-3 rounded-xl bg-surface-container-low border border-border-slate font-body-sm text-body-sm text-on-surface placeholder:text-text-muted focus:outline-none focus:border-secondary-container disabled:opacity-65"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="company-phone-input" className="font-label-sm text-[12px] text-text-muted">
                    Telefono / WhatsApp
                  </label>
                  <input
                    id="company-phone-input"
                    type="tel"
                    disabled={isReadOnly}
                    value={telefono}
                    onChange={(e) => setTelefono(e.target.value)}
                    placeholder="+39 348 1234567"
                    className="w-full h-10 px-3 rounded-xl bg-surface-container-low border border-border-slate font-body-sm text-body-sm text-on-surface placeholder:text-text-muted focus:outline-none focus:border-secondary-container disabled:opacity-65"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="company-city-input" className="font-label-sm text-[12px] text-text-muted">
                    Comune
                  </label>
                  <input
                    id="company-city-input"
                    type="text"
                    disabled={isReadOnly}
                    value={comune}
                    onChange={(e) => setComune(e.target.value)}
                    placeholder="Es. Milano"
                    className="w-full h-10 px-3 rounded-xl bg-surface-container-low border border-border-slate font-body-sm text-body-sm text-on-surface placeholder:text-text-muted focus:outline-none focus:border-secondary-container disabled:opacity-65"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="company-prov-input" className="font-label-sm text-[12px] text-text-muted">
                    Provincia
                  </label>
                  <input
                    id="company-prov-input"
                    type="text"
                    maxLength={4}
                    disabled={isReadOnly}
                    value={provincia}
                    onChange={(e) => setProvincia(e.target.value.toUpperCase())}
                    placeholder="Es. MI"
                    className="w-full h-10 px-3 rounded-xl bg-surface-container-low border border-border-slate font-body-sm text-body-sm text-on-surface placeholder:text-text-muted focus:outline-none focus:border-secondary-container disabled:opacity-65"
                  />
                </div>
              </div>
            </div>

            {/* Sezione Sincronizzazione Cloud */}
            <div className="flex flex-col gap-2.5 pt-3 border-t border-border-slate/80">
              <div className="flex flex-col gap-0.5">
                <span className="font-label-md text-label-md font-bold text-on-surface flex items-center gap-2">
                  <Cloud className="w-4 h-4 text-secondary-container shrink-0" />
                  <span>Sincronizzazione Cloud</span>
                </span>
                <p className="font-body-sm text-[12px] text-text-muted">
                  Salva i tuoi preventivi online o aggiorna questo dispositivo con gli ultimi dati.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  id="account-push-cloud-btn"
                  disabled={cloudBusy !== null}
                  aria-disabled={isReadOnly}
                  onClick={handlePushToCloud}
                  className={`min-h-[48px] px-4 py-2 rounded-xl bg-primary-container text-on-primary flex items-center justify-center gap-2.5 shadow-sm disabled:opacity-60 transition-opacity ${
                    isReadOnly ? "opacity-65 cursor-not-allowed" : "hover:opacity-95 cursor-pointer"
                  }`}
                >
                  {isReadOnly ? (
                    <Lock className="w-4 h-4 text-secondary-container shrink-0" />
                  ) : (
                    <CloudUpload className="w-4 h-4 text-secondary-container shrink-0" />
                  )}
                  <span className="font-label-md text-label-md font-bold">
                    {cloudBusy === "push"
                      ? "Sincronizzazione..."
                      : isReadOnly
                        ? "Sync Bloccato (Prova Scaduta)"
                        : "Sincronizza Ora"}
                  </span>
                </button>
                <button
                  type="button"
                  id="account-pull-cloud-btn"
                  disabled={cloudBusy !== null}
                  aria-disabled={isReadOnly}
                  onClick={handlePullFromCloud}
                  className={`min-h-[48px] px-4 py-2 rounded-xl bg-surface-container-low border border-border-slate text-on-surface flex items-center justify-center gap-2.5 disabled:opacity-60 transition-colors ${
                    isReadOnly ? "opacity-65 cursor-not-allowed" : "hover:bg-surface-container cursor-pointer"
                  }`}
                >
                  {isReadOnly ? (
                    <Lock className="w-4 h-4 text-secondary-container shrink-0" />
                  ) : (
                    <CloudDownload className="w-4 h-4 text-secondary-container shrink-0" />
                  )}
                  <span className="font-label-md text-label-md font-semibold">
                    {cloudBusy === "pull"
                      ? "Caricamento..."
                      : isReadOnly
                        ? "Ripristino Bloccato"
                        : "Carica dal Cloud"}
                  </span>
                </button>
              </div>
            </div>

            {/* Sezione Backup Locale Dati */}
            <div className="flex flex-col gap-2.5 pt-3 border-t border-border-slate/80">
              <div className="flex flex-col gap-0.5">
                <span className="font-label-md text-label-md font-bold text-on-surface flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-status-success shrink-0" />
                  <span>Backup Locale Dati</span>
                </span>
                <p className="font-body-sm text-[12px] text-text-muted">
                  Scarica una copia di sicurezza completa di preventivi e impostazioni sul tuo dispositivo.
                </p>
              </div>
              <button
                type="button"
                id="account-export-backup-btn"
                onClick={handleExportBackup}
                className="w-full min-h-[46px] px-4 rounded-xl bg-surface-container-low hover:bg-surface-container border border-border-slate text-on-surface font-label-md text-label-md font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4 text-secondary-container shrink-0" />
                <span>Scarica File di Backup (.json)</span>
              </button>
            </div>

            {actionNotice && (
              <p
                role="status"
                className={`rounded-xl px-3.5 py-2.5 font-body-sm text-body-sm font-medium border ${
                  actionNotice.tone === "ok"
                    ? "bg-status-success/12 border-status-success/30 text-status-success"
                    : "bg-error-container/50 border-error/30 text-on-error-container"
                }`}
              >
                {actionNotice.text}
              </p>
            )}
          </div>
        </section>
      </div>
    </StitchShell>
  );
}

