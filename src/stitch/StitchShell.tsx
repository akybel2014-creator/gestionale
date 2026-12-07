import React, { useState, useSyncExternalStore } from "react";
import { Link } from "react-router-dom";
import { Download, LogOut, X } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import Logo from "@/components/Logo";
import PwaInstallBanner from "@/components/PwaInstallBanner";
import {
  getPwaInstallState,
  subscribePwaInstall,
  triggerNativePwaInstall,
} from "@/pwa/installPromptStore";
import {
  exportLocalBackupJson,
  getLocalProfilo,
  setLocalAuthSession,
} from "@/services/gestionaleAccessAndSync";
import { getPocketChats } from "./pocketStore";
import { useTrialSession } from "./TrialGuard";

type ActiveTab = "dashboard" | "preventivo" | "whatsapp" | "listini" | "none";

interface StitchShellProps {
  title?: string;
  activeTab: ActiveTab;
  showFourTabs?: boolean;
  allowReadOnlyMode?: boolean;
  children: React.ReactNode;
}

function WhatsAppIcon({ className = "w-6 h-6" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.816 9.816 0 0 0 12.04 2zm0 18.15c-1.48 0-2.93-.4-4.2-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.13 8.13 0 0 1-1.25-4.38c0-4.5 3.66-8.15 8.16-8.15 2.18 0 4.23.85 5.77 2.39 1.54 1.54 2.39 3.59 2.39 5.77 0 4.5-3.66 8.15-8.16 8.15zm4.47-6.1c-.24-.12-1.45-.72-1.68-.8-.23-.08-.39-.12-.56.12-.17.24-.64.8-.79.96-.14.16-.29.18-.53.06-.24-.12-1.03-.38-1.96-1.21-.72-.65-1.21-1.45-1.36-1.69-.14-.24-.02-.37.1-.49.11-.11.24-.29.36-.43.12-.14.16-.24.24-.4.08-.16.04-.3-.02-.42-.06-.12-.56-1.35-.77-1.85-.2-.49-.41-.42-.56-.43h-.48c-.16 0-.43.06-.66.31-.23.24-.87.85-.87 2.07 0 1.22.89 2.4 1.01 2.56.12.16 1.75 2.67 4.23 3.74.59.25 1.05.41 1.41.52.59.19 1.13.16 1.56.1.47-.07 1.45-.59 1.65-1.16.2-.57.2-1.06.14-1.16-.06-.1-.23-.16-.47-.28z" />
    </svg>
  );
}

export default function StitchShell({
  activeTab,
  showFourTabs = true,
  allowReadOnlyMode = false,
  children,
}: StitchShellProps) {
  const { user, azienda, logout } = useAuth() as {
    user?: { name?: string; email?: string } | null;
    azienda?: { nome?: string } | null;
    logout?: () => Promise<void>;
  };
  const { trial, trialLoading, isSubscribed, countdownText, openPaywall } = useTrialSession();
  const isExpiredLocked = trial.isExpired && !isSubscribed;

  const pwaState = useSyncExternalStore(
    subscribePwaInstall,
    getPwaInstallState,
    getPwaInstallState
  );
  const [showIosGuide, setShowIosGuide] = useState(false);

  const handleInstallClick = async () => {
    if (pwaState.canPromptNatively) {
      await triggerNativePwaInstall();
      return;
    }
    if (pwaState.isIos) {
      setShowIosGuide(true);
    }
  };

  const localProfilo = getLocalProfilo();
  const draftCount = getPocketChats().filter((c) => c.status === "Bozza").length;
  const displayName =
    azienda?.nome ||
    user?.name ||
    localProfilo?.ragioneSociale ||
    localProfilo?.nomeCompleto ||
    user?.email?.split("@")[0] ||
    localProfilo?.email?.split("@")[0] ||
    "Artigiano";

  const handleLogout = async () => {
    setLocalAuthSession(false);
    if (typeof logout === "function") {
      await logout();
    }
  };

  return (
    <div className="stitch-app bg-surface font-body-md text-on-surface flex flex-col min-h-screen w-full overflow-x-clip">
      <header className="fixed top-0 inset-x-0 z-50 bg-primary-container/95 backdrop-blur-xl pt-safe shadow-[0_1px_8px_rgba(0,0,0,0.08)]">
        <div className="w-full max-w-5xl lg:max-w-7xl mx-auto h-16 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-2 lg:gap-6">
          <Link
            to="/"
            aria-label="CasaLavoroPRO — Torna alla Dashboard"
            className="flex items-center shrink-0"
          >
            <Logo size={32} className="[&>span]:text-lg sm:[&>span]:text-xl" />
          </Link>

          {/* Navigazione desktop (>= 1024px) integrata nell'header scuro */}
          <nav
            aria-label="Navigazione gestionale desktop"
            className="hidden lg:flex items-center gap-1.5"
          >
            <Link
              to="/"
              aria-current={activeTab === "dashboard" ? "page" : undefined}
              className={`h-10 px-3.5 rounded-xl font-label-md text-label-md font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === "dashboard"
                  ? "text-on-primary bg-primary shadow-sm"
                  : "text-on-primary-container hover:text-on-primary hover:bg-white/10"
              }`}
            >
              <span className="material-symbols-outlined text-lg" aria-hidden="true">dashboard</span>
              <span>Dashboard</span>
            </Link>
            <Link
              to="/preventivo"
              aria-current={activeTab === "preventivo" ? "page" : undefined}
              className={`h-10 px-3.5 rounded-xl font-label-md text-label-md font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === "preventivo"
                  ? "text-on-primary bg-primary shadow-sm"
                  : "text-on-primary-container hover:text-on-primary hover:bg-white/10"
              }`}
            >
              <span className="material-symbols-outlined text-lg" aria-hidden="true">post_add</span>
              <span>Preventivo</span>
            </Link>
            <Link
              to="/whatsapp"
              aria-current={activeTab === "whatsapp" ? "page" : undefined}
              className={`h-10 px-3.5 rounded-xl font-label-md text-label-md font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === "whatsapp"
                  ? "text-[#25D366] bg-primary shadow-sm"
                  : "text-[#25D366] hover:bg-white/10"
              }`}
            >
              <WhatsAppIcon className="w-4 h-4 shrink-0" />
              <span>WhatsApp</span>
            </Link>
            {showFourTabs && (
              <Link
                to="/listini-iva"
                aria-current={activeTab === "listini" ? "page" : undefined}
                className={`h-10 px-3.5 rounded-xl font-label-md text-label-md font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === "listini"
                    ? "text-on-primary bg-primary shadow-sm"
                    : "text-on-primary-container hover:text-on-primary hover:bg-white/10"
                }`}
              >
                <span className="material-symbols-outlined text-lg" aria-hidden="true">tune</span>
                <span>Listini &amp; IVA</span>
              </Link>
            )}
          </nav>

          <div className="flex items-center gap-2 min-w-0">
            {!pwaState.isInstalled && (pwaState.canPromptNatively || pwaState.isIos) && (
              <button
                type="button"
                id="header-install-pwa-btn"
                onClick={handleInstallClick}
                aria-label="Installa CasaLavoroPRO sul dispositivo"
                title="Installa CasaLavoroPRO sul dispositivo"
                className="shrink-0 h-8 px-2.5 rounded-lg bg-secondary-container hover:opacity-95 text-on-secondary font-label-sm text-[11px] font-bold flex items-center gap-1 transition-opacity cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Installa</span>
              </button>
            )}
            <Link
              to="/whatsapp"
              aria-label={draftCount > 0 ? `Notifiche WhatsApp (${draftCount} bozze)` : "Notifiche WhatsApp"}
              className="w-10 h-10 flex items-center justify-center rounded-full text-on-primary-container hover:text-on-primary relative transition-colors shrink-0"
            >
              <span className="material-symbols-outlined text-xl" aria-hidden="true">notifications</span>
              {draftCount > 0 && (
                <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-secondary-container" aria-hidden="true" />
              )}
            </Link>
            <Link
              to="/listini-iva"
              aria-label={`Profilo azienda ${displayName} e Listini IVA`}
              className="flex items-center gap-1.5 min-w-0 px-2.5 py-1.5 rounded-lg hover:bg-white/10 transition-colors"
            >
              <span className="font-label-sm text-xs font-semibold text-on-primary truncate max-w-[130px] sm:max-w-[200px]">
                {displayName}
              </span>
            </Link>
            <button
              type="button"
              id="header-logout-btn"
              onClick={handleLogout}
              aria-label="Esci dall'account"
              title="Esci dall'account"
              className="shrink-0 h-8 px-2.5 rounded-lg bg-white/10 hover:bg-white/20 text-on-primary font-label-sm text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Esci</span>
            </button>
          </div>
        </div>
      </header>

      {/* Area principale: compatta su mobile, più ampia su PC (>= 1024px) */}
      <main
        aria-label="Contenuto principale del gestionale"
        className="flex flex-col relative w-full max-w-5xl lg:max-w-7xl mx-auto pt-20 pb-28 lg:pb-12 px-4 sm:px-6 lg:px-8 bg-surface flex-1"
      >
        {!trialLoading && !isSubscribed && countdownText && (
          <p
            id="trial-countdown-text"
            className={`mb-3 text-xs font-medium tabular-nums ${
              trial.isExpired ? "text-error" : "text-on-surface-variant"
            }`}
          >
            {countdownText}
          </p>
        )}
        <PwaInstallBanner onShowIosGuide={() => setShowIosGuide(true)} />
        {isExpiredLocked && allowReadOnlyMode && (
          <div
            role="alert"
            className="mb-4 rounded-2xl bg-error-container/70 border border-error/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="material-symbols-outlined text-error text-xl shrink-0" aria-hidden="true">
                lock
              </span>
              <p className="font-body-sm text-body-sm text-on-error-container font-medium">
                Prova gratuita di 30 giorni terminata: modalità sola lettura attiva. Puoi consultare i dati ed esportare PDF o backup.
              </p>
            </div>
            <button
              type="button"
              onClick={openPaywall}
              className="min-h-[36px] px-3.5 rounded-xl bg-secondary-container text-on-secondary font-label-sm text-label-sm font-bold shrink-0 cursor-pointer hover:opacity-95"
            >
              Attiva Abbonamento
            </button>
          </div>
        )}
        {isExpiredLocked && !allowReadOnlyMode ? (
          <section
            aria-label="Funzionalità bloccata per scadenza prova"
            className="w-full max-w-lg mx-auto my-8 bg-surface-card rounded-2xl p-6 shadow-md border border-border-slate flex flex-col items-center text-center gap-4"
          >
            <div className="w-12 h-12 rounded-2xl bg-error-container text-error flex items-center justify-center">
              <span className="material-symbols-outlined text-2xl" aria-hidden="true">
                lock
              </span>
            </div>
            <div className="flex flex-col gap-1.5">
              <h2 className="font-headline-sm text-headline-sm font-bold text-on-surface">
                Prova gratuita di 30 giorni scaduta
              </h2>
              <p className="font-body-sm text-body-sm text-text-muted leading-relaxed">
                Questa sezione avanzata del gestionale richiede un abbonamento attivo. I tuoi preventivi locali e i backup restano sempre accessibili in sola lettura.
              </p>
            </div>
            <div className="w-full flex flex-col gap-2.5 pt-1">
              <button
                type="button"
                onClick={openPaywall}
                className="w-full min-h-[48px] rounded-xl bg-secondary-container hover:opacity-95 text-on-secondary font-label-md text-label-md font-bold flex items-center justify-center gap-2 cursor-pointer"
              >
                <span className="material-symbols-outlined text-lg" aria-hidden="true">
                  workspace_premium
                </span>
                <span>Attiva Abbonamento</span>
              </button>
              <Link
                to="/"
                className="w-full min-h-[44px] rounded-xl bg-surface-container-low hover:bg-surface-container border border-border-slate text-on-surface font-label-md text-label-md font-semibold flex items-center justify-center"
              >
                Torna ai Preventivi (sola lettura)
              </Link>
              <button
                type="button"
                onClick={() => exportLocalBackupJson()}
                className="w-full min-h-[42px] rounded-xl bg-surface-container-low hover:bg-surface-container border border-border-slate text-on-surface-variant font-label-sm text-label-sm font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Download className="w-4 h-4 text-secondary-container" aria-hidden="true" />
                <span>Scarica Backup (.json)</span>
              </button>
            </div>
          </section>
        ) : (
          children
        )}
      </main>

      {/* Barra inferiore fissa mantenuta su smartphone / tablet (< 1024px) */}
      <nav
        aria-label="Navigazione gestionale mobile"
        className="lg:hidden fixed bottom-0 inset-x-0 z-50 pb-safe bg-primary-container/95 backdrop-blur-xl shadow-[0_-2px_12px_rgba(0,0,0,0.12)]"
        data-active-classes="text-on-primary bg-primary"
      >
        {showFourTabs ? (
          <div className="w-full max-w-5xl mx-auto flex items-center justify-around h-16 px-2 sm:px-4">
            <Link
              to="/"
              aria-current={activeTab === "dashboard" ? "page" : undefined}
              className={`flex flex-col items-center justify-center gap-0.5 min-w-[64px] h-12 rounded-xl transition-all duration-150 relative ${
                activeTab === "dashboard"
                  ? "text-on-primary bg-primary"
                  : "text-on-primary-container hover:text-on-primary"
              }`}
              data-path="dashboard-preventivi"
            >
              <span className="material-symbols-outlined text-2xl" aria-hidden="true">dashboard</span>
              <span className="font-label-sm text-label-sm">Dashboard</span>
            </Link>
            <Link
              to="/preventivo"
              aria-current={activeTab === "preventivo" ? "page" : undefined}
              className={`flex flex-col items-center justify-center gap-0.5 min-w-[64px] h-12 rounded-xl transition-all duration-150 relative ${
                activeTab === "preventivo"
                  ? "text-on-primary bg-primary"
                  : "text-on-primary-container hover:text-on-primary"
              }`}
              data-path="preventivatore-dettagliato"
            >
              <span className="material-symbols-outlined text-2xl" aria-hidden="true">post_add</span>
              <span className="font-label-sm text-label-sm">Preventivo</span>
            </Link>
            <Link
              to="/whatsapp"
              aria-label={draftCount > 0 ? `WhatsApp (${draftCount} bozze)` : "WhatsApp"}
              aria-current={activeTab === "whatsapp" ? "page" : undefined}
              className={`flex items-center justify-center min-w-[64px] h-12 rounded-xl transition-all duration-150 relative ${
                activeTab === "whatsapp"
                  ? "text-[#25D366] bg-primary"
                  : "text-[#25D366] hover:opacity-90"
              }`}
              data-path="whatsapp-messaging-hub"
            >
              <div className="relative flex items-center justify-center">
                <WhatsAppIcon className="w-7 h-7" />
                {draftCount > 0 && (
                  <span className="absolute -top-1.5 -right-2 px-1 py-0.2 rounded-full bg-secondary-container text-on-secondary font-label-sm text-[10px] leading-tight font-bold tabular-nums" aria-hidden="true">
                    {draftCount}
                  </span>
                )}
              </div>
            </Link>
            <Link
              to="/listini-iva"
              aria-current={activeTab === "listini" ? "page" : undefined}
              className={`flex flex-col items-center justify-center gap-0.5 min-w-[64px] px-2 h-12 rounded-xl transition-all duration-150 relative ${
                activeTab === "listini"
                  ? "text-on-primary bg-primary"
                  : "text-on-primary-container hover:text-on-primary"
              }`}
              data-path="listini-iva"
            >
              <span className="material-symbols-outlined text-2xl" aria-hidden="true">tune</span>
              <span className="font-label-sm text-label-sm whitespace-nowrap">Listini &amp; IVA</span>
            </Link>
          </div>
        ) : (
          <div className="w-full max-w-5xl mx-auto flex items-center justify-around h-16 px-2 sm:px-4">
            <Link
              to="/"
              aria-current={activeTab === "dashboard" ? "page" : undefined}
              className={`flex flex-col items-center justify-center gap-0.5 min-w-[72px] h-12 rounded-xl transition-all duration-150 ${
                activeTab === "dashboard"
                  ? "text-on-primary bg-primary"
                  : "text-on-primary-container hover:text-on-primary"
              }`}
              data-path="dashboard"
            >
              <span className="material-symbols-outlined text-2xl" aria-hidden="true">dashboard</span>
              <span className="font-label-sm text-label-sm">Dashboard</span>
            </Link>
            <Link
              to="/preventivo"
              aria-current={activeTab === "preventivo" ? "page" : undefined}
              className={`flex flex-col items-center justify-center gap-0.5 min-w-[72px] h-12 rounded-xl transition-all duration-150 relative ${
                activeTab === "preventivo"
                  ? "text-on-primary bg-primary"
                  : "text-on-primary-container hover:text-on-primary"
              }`}
              data-path="nuovo-preventivo"
            >
              <span className="material-symbols-outlined text-2xl" aria-hidden="true">post_add</span>
              <span className="font-label-sm text-label-sm">Preventivo</span>
            </Link>
            <Link
              to="/whatsapp"
              aria-label={draftCount > 0 ? `WhatsApp (${draftCount} bozze)` : "WhatsApp"}
              aria-current={activeTab === "whatsapp" ? "page" : undefined}
              className={`flex items-center justify-center min-w-[72px] h-12 rounded-xl transition-all duration-150 relative ${
                activeTab === "whatsapp"
                  ? "text-[#25D366] bg-primary"
                  : "text-[#25D366] hover:opacity-90"
              }`}
              data-path="whatsapp-hub"
            >
              <div className="relative flex items-center justify-center">
                <WhatsAppIcon className="w-7 h-7" />
                {draftCount > 0 && (
                  <span className="absolute -top-1.5 -right-2 px-1 py-0.2 rounded-full bg-secondary-container text-on-secondary font-label-sm text-[10px] leading-tight font-bold tabular-nums" aria-hidden="true">
                    {draftCount}
                  </span>
                )}
              </div>
            </Link>
          </div>
        )}
      </nav>

      {showIosGuide && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="ios-install-title"
          className="fixed inset-0 z-[90] bg-primary/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowIosGuide(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-surface-card rounded-2xl p-5 shadow-2xl border border-border-slate flex flex-col gap-3"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 id="ios-install-title" className="font-headline-sm text-headline-sm text-on-surface font-bold">
                Installa su iPhone e iPad
              </h2>
              <button
                type="button"
                aria-label="Chiudi"
                onClick={() => setShowIosGuide(false)}
                className="w-8 h-8 rounded-full bg-surface-container-low flex items-center justify-center text-on-surface-variant cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="font-body-sm text-body-sm text-on-surface-variant leading-relaxed">
              Tocca l&apos;icona <strong>Condividi</strong> nella barra di Safari e scegli{" "}
              <strong>Aggiungi a schermata Home</strong> per aprire CasaLavoroPRO come app.
            </p>
            <button
              type="button"
              onClick={() => setShowIosGuide(false)}
              className="w-full min-h-[42px] rounded-xl bg-primary-container text-on-primary font-label-md text-label-md font-bold cursor-pointer"
            >
              Ho capito
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
