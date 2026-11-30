import React, { useState } from "react";
import { Link } from "react-router-dom";
import {
  Cloud,
  CloudDownload,
  CloudUpload,
  Download,
  RefreshCw,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import PaywallRegistrationGate from "@/components/PaywallRegistrationGate";
import {
  exportLocalBackupPdf,
  getCachedAccessEvaluation,
  getLocalInterventi,
  getLocalPreventivi,
  getLocalProfilo,
  getSyncStatusMeta,
  isPreviewTestMode,
  pullFromCloud,
  setLocalAuthSession,
  setSimulatedAccessState,
  syncToCloud,
  verifyAccessAndTrialOnDemand,
  type AccessEvaluation,
  type AccessState,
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

const STATI_ACCESSO: Array<{
  id: AccessState;
  label: string;
  hint: string;
}> = [
  { id: "trial_active", label: "Prova attiva", hint: "30 giorni disponibili" },
  { id: "needs_registration", label: "Registrazione richiesta", hint: "Prova scaduta senza account" },
  { id: "needs_subscription", label: "Abbonamento richiesto", hint: "Account registrato senza piano" },
  { id: "active", label: "Abbonamento attivo", hint: "Accesso completo sbloccato" },
];

const ETICHETTE_STATO: Record<AccessState, string> = {
  trial_active: "Prova attiva",
  needs_registration: "Registrazione richiesta",
  needs_subscription: "Abbonamento richiesto",
  active: "Abbonamento attivo",
};

export default function ListiniIvaPage() {
  const { trial, requireActiveTrial, openPaywall } = useTrialSession();
  const isReadOnly = trial.isExpired;
  const initial = getPocketSettings();

  const [hourlyRate, setHourlyRate] = useState<string>(String(initial.hourlyRate));
  const [defaultVatId, setDefaultVatId] = useState<VatOptionId>(initial.defaultVatId);
  const [defaultBonusId, setDefaultBonusId] = useState<BonusOptionId>(initial.defaultBonusId);
  const [savedNotice, setSavedNotice] = useState(false);

  // Stato locale account, sincronizzazione su richiesta e simulazione (nessun ciclo automatico)
  const [accessEval, setAccessEval] = useState<AccessEvaluation>(() =>
    getCachedAccessEvaluation()
  );
  const [syncMeta, setSyncMeta] = useState<SyncStatusMeta>(() => getSyncStatusMeta());
  const [profilo, setProfilo] = useState(() => getLocalProfilo());
  const [previewMode, setPreviewMode] = useState(() => isPreviewTestMode());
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
    setProfilo(getLocalProfilo());
    setPreviewMode(isPreviewTestMode());
  };

  const adjustRate = (delta: number) => {
    if (!requireActiveTrial()) return;
    const next = Math.max(5, Math.round((safeRate + delta) * 100) / 100);
    setHourlyRate(String(next));
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!requireActiveTrial()) return;
    const saved = savePocketSettings({
      hourlyRate: safeRate,
      defaultVatId,
      defaultBonusId,
    });
    setHourlyRate(String(saved.hourlyRate));
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3000);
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
    if (cloudBusy) return;
    setCloudBusy("push");
    setActionNotice(null);
    try {
      const res = await syncToCloud({
        userId: profilo?.id || "",
        profiloId: profilo?.id ?? null,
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
      setHourlyRate(String(updatedSettings.hourlyRate));
      setDefaultVatId(updatedSettings.defaultVatId);
      setDefaultBonusId(updatedSettings.defaultBonusId);
      setActionNotice({
        tone: res.ok ? "ok" : "warn",
        text: res.message,
      });
    } finally {
      setCloudBusy(null);
    }
  };

  const handleExportBackup = () => {
    const filename = exportLocalBackupPdf();
    setActionNotice({
      tone: "ok",
      text: `Backup PDF esportato: ${filename}`,
    });
  };

  // Simula gli stati di blocco/accesso senza bloccare la navigazione
  const handleSimulateState = (nextState: AccessState) => {
    const nextEval = setSimulatedAccessState(nextState);
    setAccessEval(nextEval);
    setActionNotice({
      tone: "ok",
      text: nextEval.message,
    });
  };

  const showGatePreview =
    accessEval.accessState === "needs_registration" ||
    accessEval.accessState === "needs_subscription";

  return (
    <StitchShell title="Listini & IVA" activeTab="listini" showFourTabs>
      <div className="w-full max-w-xl lg:max-w-6xl mx-auto pb-8 grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
        {/* Colonna Sinistra: Tariffa Base e Impostazioni Fiscali */}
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

        {/* Colonna Destra: Profilo, Backup .json, Sincronizzazione Neon su richiesta e Simulatore Stato */}
        <section className="lg:col-span-6 flex flex-col gap-5">
          <div className="bg-surface-card rounded-2xl p-5 shadow-sm border border-border-slate/80 flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-headline-sm text-headline-sm text-on-surface font-bold flex items-center gap-2">
                  <UserCheck className="w-5 h-5 text-secondary-container shrink-0" />
                  <span>Profilo, Sincronizzazione e Backup</span>
                </h2>
                <p className="font-body-sm text-body-sm text-text-muted mt-0.5">
                  {previewMode
                    ? "Modalità profilo di prova attiva in locale."
                    : "Dati salvati sul dispositivo con sincronizzazione cloud su richiesta."}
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

            {/* Riepilogo profilo locale */}
            <div className="rounded-xl bg-surface-container-low border border-border-slate p-3.5 flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-label-md text-label-md font-bold text-on-surface">
                  {profilo?.ragioneSociale || profilo?.nomeCompleto || "Profilo Locale"}
                </span>
                <span className="font-label-sm text-[11px] font-bold px-2.5 py-0.5 rounded-lg bg-primary-container text-on-primary">
                  {ETICHETTE_STATO[accessEval.accessState]}
                </span>
              </div>
              <p className="font-body-sm text-body-sm text-on-surface-variant">
                {profilo?.email || "Nessuna email impostata"}
                {profilo?.telefono ? ` · ${profilo.telefono}` : ""}
              </p>
              <p className="font-body-sm text-[12px] text-text-muted">
                Archivio locale: {localCounts.preventivi} preventivi, {localCounts.interventi}{" "}
                interventi · {syncMeta.lastCloudMessage}
              </p>
            </div>

            {/* Azioni esplicite verso Neon /api/gestionale */}
            <div className="flex flex-col gap-2">
              <span className="font-label-sm text-label-sm font-semibold text-on-surface flex items-center gap-1.5">
                <Cloud className="w-4 h-4 text-primary shrink-0" />
                <span>Sincronizzazione Cloud Neon (solo su clic)</span>
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <button
                  type="button"
                  id="account-verify-neon-btn"
                  disabled={cloudBusy !== null}
                  onClick={handleVerifyOnDemand}
                  className="min-h-[44px] px-3 rounded-xl bg-surface-container-low hover:bg-surface-container border border-border-slate text-on-surface font-label-sm text-label-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4 text-primary shrink-0" />
                  <span>{cloudBusy === "verify" ? "Verifica..." : "Verifica stato"}</span>
                </button>
                <button
                  type="button"
                  id="account-push-neon-btn"
                  disabled={cloudBusy !== null}
                  onClick={handlePushToCloud}
                  className="min-h-[44px] px-3 rounded-xl bg-primary-container hover:opacity-95 text-on-primary font-label-sm text-label-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-60 cursor-pointer"
                >
                  <CloudUpload className="w-4 h-4 shrink-0" />
                  <span>{cloudBusy === "push" ? "Invio..." : "Invia al cloud"}</span>
                </button>
                <button
                  type="button"
                  id="account-pull-neon-btn"
                  disabled={cloudBusy !== null}
                  onClick={handlePullFromCloud}
                  className="min-h-[44px] px-3 rounded-xl bg-surface-container-low hover:bg-surface-container border border-border-slate text-on-surface font-label-sm text-label-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-60 cursor-pointer"
                >
                  <CloudDownload className="w-4 h-4 text-secondary-container shrink-0" />
                  <span>{cloudBusy === "pull" ? "Scarico..." : "Ripristina"}</span>
                </button>
              </div>
            </div>

            {/* Esportazione Backup PDF sempre disponibile */}
            <div className="flex flex-col gap-2 pt-2 border-t border-border-slate/80">
              <span className="font-label-sm text-label-sm font-semibold text-on-surface flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-status-success shrink-0" />
                <span>Backup Locale PDF (sempre disponibile)</span>
              </span>
              <button
                type="button"
                id="account-export-pdf-btn"
                onClick={handleExportBackup}
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-surface-container-low hover:bg-surface-container border border-border-slate text-on-surface font-label-sm text-label-sm font-semibold flex items-center justify-center gap-2 cursor-pointer"
              >
                <Download className="w-4 h-4 text-secondary-container shrink-0" />
                <span>Esporta Backup</span>
              </button>
            </div>

            {/* Controllo per simulare i 4 stati di prova/abbonamento */}
            <div className="flex flex-col gap-2.5 pt-2 border-t border-border-slate/80">
              <div className="flex items-center justify-between gap-2">
                <span className="font-label-sm text-label-sm font-bold text-on-surface">
                  Simula Stato Accesso (Anteprima)
                </span>
                <span className="font-body-sm text-[11px] text-text-muted">
                  Non blocca i test
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {STATI_ACCESSO.map((opt) => {
                  const selected = accessEval.accessState === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      id={`simulate-gate-${opt.id}`}
                      onClick={() => handleSimulateState(opt.id)}
                      className={`min-h-[48px] px-3 py-2 rounded-xl border text-left transition-all cursor-pointer ${
                        selected
                          ? "bg-primary-container text-on-primary border-primary-container shadow-sm"
                          : "bg-surface-container-low hover:bg-surface-container text-on-surface border-border-slate"
                      }`}
                    >
                      <span className="block font-label-sm text-[12px] font-bold leading-tight">
                        {opt.label}
                      </span>
                      <span
                        className={`block font-body-sm text-[11px] mt-0.5 ${
                          selected ? "text-on-primary/80" : "text-text-muted"
                        }`}
                      >
                        {opt.hint}
                      </span>
                    </button>
                  );
                })}
              </div>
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

          {/* Anteprima non bloccante della schermata di fine prova */}
          {showGatePreview && (
            <div className="rounded-2xl bg-surface-container-low border border-secondary-container/40 p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-label-sm text-label-sm font-bold text-on-surface">
                  Anteprima blocco ({ETICHETTE_STATO[accessEval.accessState]})
                </span>
                <button
                  type="button"
                  onClick={() => handleSimulateState("trial_active")}
                  className="min-h-[34px] px-3 rounded-lg bg-surface-card border border-border-slate font-label-sm text-[11px] font-semibold text-on-surface hover:bg-surface-container cursor-pointer"
                >
                  Torna a prova attiva
                </button>
              </div>
              <PaywallRegistrationGate
                accessState={accessEval.accessState}
                expiresAt={accessEval.expiresAt}
                onVerifyAccess={handleVerifyOnDemand}
                onContinueLocalReadOnly={() => handleSimulateState("trial_active")}
              />
            </div>
          )}
        </section>
      </div>
    </StitchShell>
  );
}
