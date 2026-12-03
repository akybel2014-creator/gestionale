import React, { useSyncExternalStore } from "react";
import { Download, Smartphone, X } from "lucide-react";
import {
  dismissPwaBanner,
  getPwaInstallState,
  subscribePwaInstall,
  triggerNativePwaInstall,
} from "@/pwa/installPromptStore";

interface PwaInstallBannerProps {
  onShowIosGuide?: () => void;
}

export default function PwaInstallBanner({ onShowIosGuide }: PwaInstallBannerProps) {
  const state = useSyncExternalStore(
    subscribePwaInstall,
    getPwaInstallState,
    getPwaInstallState
  );

  if (state.isInstalled || state.dismissed || !state.postAuthEligible) {
    return null;
  }

  if (!state.canPromptNatively && !state.isIos) {
    return null;
  }

  const handleInstall = async () => {
    if (state.canPromptNatively) {
      await triggerNativePwaInstall();
      return;
    }
    if (state.isIos) {
      onShowIosGuide?.();
    }
  };

  return (
    <aside
      aria-label="Installa applicazione gestionale"
      data-testid="pwa-install-banner"
      className="mb-4 rounded-2xl border border-secondary-container/40 bg-primary-container text-on-primary p-4 shadow-md flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
    >
      <div className="flex items-start sm:items-center gap-3 min-w-0">
        <div className="w-10 h-10 rounded-xl bg-secondary-container text-on-secondary flex items-center justify-center shrink-0">
          <Smartphone className="w-5 h-5" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <p className="font-label-md text-label-md font-bold text-on-primary leading-snug">
            Installa CasaLavoroPRO sul dispositivo
          </p>
          <p className="font-body-sm text-xs text-on-primary-container leading-snug mt-0.5">
            {state.isIos && !state.canPromptNatively
              ? "Aggiungi l'app alla schermata Home per accedere subito ai preventivi anche offline."
              : "Un clic per avere il gestionale come app standalone su telefono, tablet o PC."}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
        <button
          type="button"
          onClick={handleInstall}
          data-testid="pwa-install-banner-btn"
          className="h-9 px-3.5 rounded-xl bg-secondary-container hover:opacity-95 text-on-secondary font-label-sm text-xs font-bold inline-flex items-center gap-1.5 transition-opacity cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{state.isIos && !state.canPromptNatively ? "Come installare" : "Installa App"}</span>
        </button>
        <button
          type="button"
          onClick={dismissPwaBanner}
          aria-label="Chiudi avviso installazione"
          data-testid="pwa-install-banner-dismiss"
          className="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 text-on-primary flex items-center justify-center transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
