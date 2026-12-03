import { ACCESS_SYNC_EVENT, SHOW_PWA_INSTALL_KEY } from "@/services/gestionaleAccessAndSync";

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
  prompt(): Promise<void>;
}

export interface PwaInstallState {
  canPromptNatively: boolean;
  isInstalled: boolean;
  isIos: boolean;
  postAuthEligible: boolean;
  dismissed: boolean;
}

const BANNER_DISMISSED_KEY = "casalavoro_pwa_banner_dismissed_v1";

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installed = false;
let initialized = false;
const listeners = new Set<() => void>();

function detectIosDevice(): boolean {
  if (typeof navigator === "undefined" || typeof window === "undefined") return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) && !(window as unknown as { MSStream?: unknown }).MSStream;
}

function detectStandaloneInstalled(): boolean {
  if (typeof window === "undefined") return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    Boolean(window.matchMedia?.("(display-mode: standalone)")?.matches) ||
    nav.standalone === true
  );
}

function readPostAuthEligible(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(SHOW_PWA_INSTALL_KEY) === "1";
  } catch {
    return false;
  }
}

function readDismissed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(BANNER_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

let cachedSnapshot: PwaInstallState = {
  canPromptNatively: false,
  isInstalled: false,
  isIos: false,
  postAuthEligible: false,
  dismissed: false,
};

function recomputeSnapshot(): void {
  const next: PwaInstallState = {
    canPromptNatively: Boolean(deferredPrompt),
    isInstalled: installed || detectStandaloneInstalled(),
    isIos: detectIosDevice(),
    postAuthEligible: readPostAuthEligible(),
    dismissed: readDismissed(),
  };

  if (
    next.canPromptNatively !== cachedSnapshot.canPromptNatively ||
    next.isInstalled !== cachedSnapshot.isInstalled ||
    next.isIos !== cachedSnapshot.isIos ||
    next.postAuthEligible !== cachedSnapshot.postAuthEligible ||
    next.dismissed !== cachedSnapshot.dismissed
  ) {
    cachedSnapshot = next;
    listeners.forEach((cb) => cb());
  }
}

export function initPwaInstallListener(): void {
  if (typeof window === "undefined" || initialized) return;
  initialized = true;
  installed = detectStandaloneInstalled();
  recomputeSnapshot();

  window.addEventListener("beforeinstallprompt", (event: Event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    recomputeSnapshot();
  });

  window.addEventListener("appinstalled", () => {
    installed = true;
    deferredPrompt = null;
    try {
      localStorage.removeItem(SHOW_PWA_INSTALL_KEY);
    } catch {
      // Ignora
    }
    recomputeSnapshot();
  });

  window.addEventListener(ACCESS_SYNC_EVENT, recomputeSnapshot);
  window.addEventListener("storage", recomputeSnapshot);
}

export function subscribePwaInstall(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getPwaInstallState(): PwaInstallState {
  return cachedSnapshot;
}

export async function triggerNativePwaInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
  if (!deferredPrompt || typeof deferredPrompt.prompt !== "function") {
    return "unavailable";
  }

  try {
    await deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    deferredPrompt = null;
    if (choice?.outcome === "accepted") {
      installed = true;
      try {
        localStorage.removeItem(SHOW_PWA_INSTALL_KEY);
      } catch {
        // Ignora
      }
      recomputeSnapshot();
      return "accepted";
    }
    recomputeSnapshot();
    return "dismissed";
  } catch {
    deferredPrompt = null;
    recomputeSnapshot();
    return "unavailable";
  }
}

export function dismissPwaBanner(): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(BANNER_DISMISSED_KEY, "1");
  } catch {
    // Ignora
  }
  recomputeSnapshot();
}
