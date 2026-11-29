import React, { useState } from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import {
  exportLocalBackupJson,
  type AccessState,
} from "@/services/gestionaleAccessAndSync";

export interface PaywallRegistrationGateProps {
  /** Stato di accesso restituito da gestionaleAccessAndSync */
  accessState: AccessState;
  /** Data di scadenza della prova (ISO string) */
  expiresAt?: string | null;
  /** Rotta o URL sicuro HTTPS per registrazione su CasaLavoroPRO */
  registrationUrl?: string;
  /** Rotta o URL sicuro HTTPS per attivazione piano completo (Sito + Gestionale) */
  subscriptionUrl?: string;
  /** Azione esplicita su click per ricontrollare /api/gestionale (nessun polling automatico) */
  onVerifyAccess?: () => Promise<void> | void;
  /** Callback opzionale per rimanere in consultazione locale / sola lettura */
  onContinueLocalReadOnly?: () => void;
  /** Contenuto protetto da mostrare quando lo stato è `trial_active` o `active` */
  children?: React.ReactNode;
}

function isSafeTargetUrl(rawUrl: string): boolean {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

interface SafeNavButtonProps {
  targetUrl: string;
  className: string;
  children: React.ReactNode;
}

function RouterNavButton({ targetUrl, className, children }: SafeNavButtonProps) {
  const navigate = useNavigate();
  const safeUrl = isSafeTargetUrl(targetUrl) ? targetUrl.trim() : "/registrati";

  return (
    <button
      type="button"
      onClick={() => {
        if (safeUrl.startsWith("/")) {
          navigate(safeUrl);
        } else {
          window.location.assign(safeUrl);
        }
      }}
      className={className}
    >
      {children}
    </button>
  );
}

function SafeTargetButton(props: SafeNavButtonProps) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <RouterNavButton {...props} />;
  }
  const safeUrl = isSafeTargetUrl(props.targetUrl) ? props.targetUrl.trim() : "/registrati";
  return (
    <button
      type="button"
      onClick={() => window.location.assign(safeUrl)}
      className={props.className}
    >
      {props.children}
    </button>
  );
}

/**
 * Gate visuale per fine periodo di prova:
 * - `needs_registration`: chiede la registrazione su CasaLavoroPRO per poi attivare il piano completo.
 * - `needs_subscription`: chiede l'attivazione dell'abbonamento completo (Sito + Gestionale).
 * - Lascia sempre visibile e funzionante l'esportazione/backup `.json` dei dati in localStorage.
 */
export default function PaywallRegistrationGate({
  accessState,
  expiresAt = null,
  registrationUrl = "/registrati",
  subscriptionUrl = "/prezzi",
  onVerifyAccess,
  onContinueLocalReadOnly,
  children,
}: PaywallRegistrationGateProps) {
  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  // Se prova attiva o abbonamento attivo, mostra il contenuto protetto
  if (accessState === "trial_active" || accessState === "active") {
    return <>{children}</>;
  }

  const needsRegistration = accessState === "needs_registration";
  const expiredLabel =
    expiresAt && !Number.isNaN(Date.parse(expiresAt))
      ? new Date(expiresAt).toLocaleDateString("it-IT")
      : null;

  const handleExportBackup = () => {
    const filename = exportLocalBackupJson();
    setBackupNotice(`Backup locale esportato: ${filename}`);
  };

  const handleManualVerify = async () => {
    if (!onVerifyAccess || checking) return;
    setChecking(true);
    try {
      await onVerifyAccess();
    } finally {
      setChecking(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="gestionale-paywall-title"
      className="w-full max-w-md mx-auto bg-surface-card rounded-3xl p-5 sm:p-6 shadow-xl border border-border-slate flex flex-col gap-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="w-11 h-11 rounded-2xl bg-secondary-container/15 text-secondary-container flex items-center justify-center shrink-0">
          <span className="material-symbols-outlined text-2xl">
            {needsRegistration ? "person_add" : "workspace_premium"}
          </span>
        </div>

        <span className="px-2.5 py-1 rounded-full bg-error-container text-on-error-container font-label-sm text-label-sm font-bold">
          {expiredLabel ? `Prova scaduta il ${expiredLabel}` : "Periodo di prova terminato"}
        </span>
      </div>

      <div>
        <h2
          id="gestionale-paywall-title"
          className="font-headline-md text-headline-md text-on-surface font-bold"
        >
          {needsRegistration
            ? "Registrati su CasaLavoroPRO per continuare"
            : "Attiva l'abbonamento completo (Sito + Gestionale)"}
        </h2>
        <p className="mt-2 font-body-sm text-body-sm sm:text-body-md text-on-surface-variant leading-relaxed">
          {needsRegistration
            ? "Il periodo di prova su questo dispositivo è terminato. Le funzioni avanzate e la sincronizzazione cloud sono temporaneamente bloccate: crea il tuo account su CasaLavoroPRO per poi attivare il piano completo (Sito + Gestionale)."
            : "Il tuo account è registrato su CasaLavoroPRO, ma richiede un abbonamento attivo per sbloccare le funzioni avanzate del gestionale e la sincronizzazione cloud su Neon."}
        </p>
      </div>

      <div className="rounded-2xl bg-surface-container-low border border-border-slate p-3.5 flex flex-col gap-1.5">
        <span className="font-label-sm text-label-sm font-bold text-on-surface flex items-center gap-1.5">
          <span className="material-symbols-outlined text-base text-status-success">
            verified_user
          </span>
          <span>I tuoi dati locali sono al sicuro</span>
        </span>
        <p className="font-body-sm text-[12px] text-text-muted leading-snug">
          Puoi sempre scaricare una copia completa in formato <strong>.json</strong> di tutti i
          preventivi, interventi e impostazioni salvati sul dispositivo.
        </p>
      </div>

      <div className="flex flex-col gap-2.5 pt-1">
        {needsRegistration ? (
          <>
            <SafeTargetButton
              targetUrl={registrationUrl}
              className="w-full h-13 rounded-2xl bg-secondary-container hover:opacity-95 active:scale-[0.98] transition-all text-on-secondary font-headline-sm text-headline-sm font-bold flex items-center justify-center gap-2 shadow-md cursor-pointer"
            >
              <span className="material-symbols-outlined text-xl">how_to_reg</span>
              <span>Registrati su CasaLavoroPRO</span>
            </SafeTargetButton>

            <SafeTargetButton
              targetUrl={subscriptionUrl}
              className="w-full h-11 rounded-2xl bg-primary-container hover:opacity-95 text-on-primary font-label-md text-label-md font-semibold flex items-center justify-center gap-2 transition-all cursor-pointer"
            >
              <span className="material-symbols-outlined text-lg">workspace_premium</span>
              <span>Attiva Abbonamento (Sito + Gestionale)</span>
            </SafeTargetButton>
          </>
        ) : (
          <SafeTargetButton
            targetUrl={subscriptionUrl}
            className="w-full h-13 rounded-2xl bg-secondary-container hover:opacity-95 active:scale-[0.98] transition-all text-on-secondary font-headline-sm text-headline-sm font-bold flex items-center justify-center gap-2 shadow-md cursor-pointer"
          >
            <span className="material-symbols-outlined text-xl">workspace_premium</span>
            <span>Attiva Piano Completo (Sito + Gestionale)</span>
          </SafeTargetButton>
        )}

        {/* Pulsante esportazione backup JSON sempre disponibile */}
        <button
          type="button"
          onClick={handleExportBackup}
          className="w-full h-11 rounded-2xl bg-surface-container-low hover:bg-surface-container border border-border-slate text-on-surface font-label-md text-label-md font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
        >
          <span className="material-symbols-outlined text-lg text-primary">download</span>
          <span>Esporta Backup Dati (.json)</span>
        </button>

        {onVerifyAccess && (
          <button
            type="button"
            disabled={checking}
            onClick={handleManualVerify}
            className="w-full min-h-[40px] rounded-xl text-primary hover:bg-surface-container-low disabled:opacity-60 font-label-sm text-label-sm font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <span className="material-symbols-outlined text-base">refresh</span>
            <span>{checking ? "Verifica in corso..." : "Ho già attivato · Verifica accesso"}</span>
          </button>
        )}

        {onContinueLocalReadOnly && (
          <button
            type="button"
            onClick={onContinueLocalReadOnly}
            className="w-full min-h-[38px] rounded-xl text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low font-label-sm text-label-sm font-medium transition-colors cursor-pointer"
          >
            Consulta solo i dati locali (sola lettura)
          </button>
        )}
      </div>

      {backupNotice && (
        <p
          role="status"
          className="rounded-xl bg-status-success/12 border border-status-success/30 text-status-success px-3.5 py-2 font-body-sm text-body-sm font-medium"
        >
          {backupNotice}
        </p>
      )}
    </div>
  );
}
