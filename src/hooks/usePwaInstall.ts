import { useCallback, useEffect, useState } from "react";

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{
    outcome: "accepted" | "dismissed";
    platform: string;
  }>;
  prompt(): Promise<void>;
}

interface NavigatorWithStandalone extends Navigator {
  standalone?: boolean;
}

export const PWA_SNOOZE_STORAGE_KEY = "desenrola_pwa_install_snoozed_until";
export const PWA_INSTALLED_STORAGE_KEY = "desenrola_pwa_installed";
const SNOOZE_DURATION_MS = 3 * 24 * 60 * 60 * 1000; // 3 dias

export function checkStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;

  const isStandaloneMq =
    typeof window.matchMedia === "function" &&
    (window.matchMedia("(display-mode: standalone)").matches ||
      window.matchMedia("(display-mode: fullscreen)").matches);

  const isIosStandalone =
    (window.navigator as NavigatorWithStandalone).standalone === true;

  const isAndroidTwa =
    typeof document !== "undefined" &&
    typeof document.referrer === "string" &&
    document.referrer.startsWith("android-app://");

  return Boolean(isStandaloneMq || isIosStandalone || isAndroidTwa);
}

export function detectIosDevice(): boolean {
  if (typeof window === "undefined") return false;
  const ua = window.navigator.userAgent || "";
  const isAppleMobile = /iPad|iPhone|iPod/i.test(ua);
  const isIpadOs =
    window.navigator.platform === "MacIntel" &&
    window.navigator.maxTouchPoints > 1;
  return isAppleMobile || isIpadOs;
}

export function detectMobileDevice(): boolean {
  if (typeof window === "undefined") return false;
  if (detectIosDevice()) return true;
  const ua = window.navigator.userAgent || "";
  if (/Android|webOS|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(ua)) {
    return true;
  }
  return window.innerWidth < 768;
}

function readSnoozed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = window.localStorage.getItem(PWA_SNOOZE_STORAGE_KEY);
    if (!raw) return false;
    const until = Number(raw);
    return Number.isFinite(until) && until > Date.now();
  } catch {
    return false;
  }
}

function readPersistedInstalled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(PWA_INSTALLED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

interface PwaStoreState {
  deferredPrompt: BeforeInstallPromptEvent | null;
  isStandalone: boolean;
  persistedInstalled: boolean;
  isSnoozed: boolean;
  manualOpen: boolean;
  isIos: boolean;
  isMobile: boolean;
}

const subscribers = new Set<() => void>();
let listenersInitialized = false;

let state: PwaStoreState = {
  deferredPrompt: null,
  isStandalone: checkStandaloneDisplay(),
  persistedInstalled: readPersistedInstalled(),
  isSnoozed: readSnoozed(),
  manualOpen: false,
  isIos: detectIosDevice(),
  isMobile: detectMobileDevice(),
};

function emitChange() {
  subscribers.forEach((listener) => listener());
}

function handleBeforeInstallPrompt(event: Event) {
  event.preventDefault();
  const promptEvent = event as BeforeInstallPromptEvent;
  const standalone = checkStandaloneDisplay();

  // If browser fires beforeinstallprompt outside standalone mode, the app is not currently installed
  if (!standalone) {
    try {
      window.localStorage.removeItem(PWA_INSTALLED_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
  }

  state = {
    ...state,
    deferredPrompt: promptEvent,
    isStandalone: standalone,
    persistedInstalled: standalone ? state.persistedInstalled : false,
  };
  emitChange();
}

function handleAppInstalled() {
  try {
    window.localStorage.setItem(PWA_INSTALLED_STORAGE_KEY, "true");
  } catch {
    // ignore storage errors
  }

  state = {
    ...state,
    deferredPrompt: null,
    isStandalone: true,
    persistedInstalled: true,
    manualOpen: false,
  };
  emitChange();
}

function handleResizeOrDisplayChange() {
  const nextStandalone = checkStandaloneDisplay();
  const nextMobile = detectMobileDevice();
  const nextIos = detectIosDevice();

  if (
    nextStandalone !== state.isStandalone ||
    nextMobile !== state.isMobile ||
    nextIos !== state.isIos
  ) {
    state = {
      ...state,
      isStandalone: nextStandalone,
      isMobile: nextMobile,
      isIos: nextIos,
    };
    emitChange();
  }
}

export function initPwaInstallListeners() {
  if (typeof window === "undefined" || listenersInitialized) return;
  listenersInitialized = true;

  state = {
    ...state,
    isStandalone: checkStandaloneDisplay(),
    persistedInstalled: readPersistedInstalled(),
    isSnoozed: readSnoozed(),
    isIos: detectIosDevice(),
    isMobile: detectMobileDevice(),
  };

  window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
  window.addEventListener("appinstalled", handleAppInstalled);
  window.addEventListener("resize", handleResizeOrDisplayChange);

  if (typeof window.matchMedia === "function") {
    const mq = window.matchMedia("(display-mode: standalone)");
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", handleResizeOrDisplayChange);
    }
  }
}

// Initialize immediately on module load so early beforeinstallprompt events are captured
initPwaInstallListeners();

export function resetPwaInstallStateForTests() {
  state = {
    deferredPrompt: null,
    isStandalone: checkStandaloneDisplay(),
    persistedInstalled: readPersistedInstalled(),
    isSnoozed: readSnoozed(),
    manualOpen: false,
    isIos: detectIosDevice(),
    isMobile: detectMobileDevice(),
  };
  emitChange();
}

export function usePwaInstall() {
  const [snapshot, setSnapshot] = useState<PwaStoreState>(() => {
    initPwaInstallListeners();
    return state;
  });

  useEffect(() => {
    initPwaInstallListeners();
    const onStoreChange = () => setSnapshot(state);
    subscribers.add(onStoreChange);
    // Sync latest state on mount
    setSnapshot(state);
    return () => {
      subscribers.delete(onStoreChange);
    };
  }, []);

  const isInstalled = snapshot.isStandalone || snapshot.persistedInstalled;
  const canNativePrompt = Boolean(snapshot.deferredPrompt) && !isInstalled;

  const triggerInstall = useCallback(async (): Promise<
    "accepted" | "dismissed" | "manual-guide"
  > => {
    if (state.deferredPrompt) {
      const promptEvent = state.deferredPrompt;
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;

      if (choice.outcome === "accepted") {
        try {
          window.localStorage.setItem(PWA_INSTALLED_STORAGE_KEY, "true");
        } catch {
          // ignore storage errors
        }
        state = {
          ...state,
          deferredPrompt: null,
          persistedInstalled: true,
          manualOpen: false,
        };
        emitChange();
        return "accepted";
      }

      state = {
        ...state,
        deferredPrompt: null,
        manualOpen: false,
      };
      emitChange();
      return "dismissed";
    }

    // No native prompt available (e.g., iOS Safari): open step-by-step install guide
    state = {
      ...state,
      manualOpen: true,
    };
    emitChange();
    return "manual-guide";
  }, []);

  const dismissPrompt = useCallback(() => {
    const snoozeUntil = Date.now() + SNOOZE_DURATION_MS;
    try {
      window.localStorage.setItem(PWA_SNOOZE_STORAGE_KEY, String(snoozeUntil));
    } catch {
      // ignore storage errors
    }

    state = {
      ...state,
      isSnoozed: true,
      manualOpen: false,
    };
    emitChange();
  }, []);

  const openInstallPrompt = useCallback(() => {
    state = {
      ...state,
      manualOpen: true,
    };
    emitChange();
  }, []);

  return {
    isInstalled,
    isIos: snapshot.isIos,
    isMobile: snapshot.isMobile,
    isSnoozed: snapshot.isSnoozed,
    manualOpen: snapshot.manualOpen,
    canNativePrompt,
    canShowInstallAction: !isInstalled && (canNativePrompt || snapshot.isMobile),
    triggerInstall,
    dismissPrompt,
    openInstallPrompt,
  };
}
