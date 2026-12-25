import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PwaInstallPrompt from "@/components/PwaInstallPrompt";
import {
  BeforeInstallPromptEvent,
  PWA_INSTALLED_STORAGE_KEY,
  PWA_SNOOZE_STORAGE_KEY,
  resetPwaInstallStateForTests,
} from "@/hooks/usePwaInstall";

function mockMatchMedia(standaloneMatches: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches:
        standaloneMatches &&
        (query === "(display-mode: standalone)" ||
          query === "(display-mode: fullscreen)"),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

function mockUserAgent(ua: string, width = 390) {
  Object.defineProperty(window.navigator, "userAgent", {
    configurable: true,
    value: ua,
  });
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
}

describe("PwaInstallPrompt & usePwaInstall", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    mockMatchMedia(false);
    mockUserAgent(
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36",
      390
    );
    resetPwaInstallStateForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not prompt when the app is already installed in standalone mode", () => {
    mockMatchMedia(true);
    resetPwaInstallStateForTests();

    render(<PwaInstallPrompt />);
    act(() => {
      vi.advanceTimersByTime(2000);
    });

    expect(
      screen.queryByRole("dialog", { name: /Instalar aplicativo Desenrola AI/i })
    ).not.toBeInTheDocument();
  });

  it("captures beforeinstallprompt on Android mobile and triggers native install on click", async () => {
    const promptSpy = vi.fn().mockResolvedValue(undefined);
    const fakeEvent = Object.assign(
      new Event("beforeinstallprompt", { cancelable: true }),
      {
        platforms: ["web"],
        prompt: promptSpy,
        userChoice: Promise.resolve({
          outcome: "accepted" as const,
          platform: "web",
        }),
      }
    ) as BeforeInstallPromptEvent;

    render(<PwaInstallPrompt />);

    act(() => {
      window.dispatchEvent(fakeEvent);
    });

    act(() => {
      vi.advanceTimersByTime(600);
    });

    const installBtn = screen.getByRole("button", { name: /Instalar agora/i });
    expect(installBtn).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(installBtn);
      await Promise.resolve();
    });

    expect(promptSpy).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(PWA_INSTALLED_STORAGE_KEY)).toBe("true");
    expect(
      screen.queryByRole("dialog", { name: /Instalar aplicativo Desenrola AI/i })
    ).not.toBeInTheDocument();
  });

  it("shows iOS Safari Add to Home Screen instructions on iPhone when not installed", () => {
    mockUserAgent(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
      390
    );
    resetPwaInstallStateForTests();

    render(<PwaInstallPrompt />);

    act(() => {
      vi.advanceTimersByTime(1500);
    });

    expect(screen.getByText(/Adicionar à Tela de Início/i)).toBeInTheDocument();
    expect(screen.getByText(/Compartilhar/i)).toBeInTheDocument();
  });

  it("snoozes automatic prompt when dismissed", () => {
    render(<PwaInstallPrompt />);

    act(() => {
      vi.advanceTimersByTime(1500);
    });

    expect(
      screen.getByRole("dialog", { name: /Instalar aplicativo Desenrola AI/i })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Agora não/i }));

    expect(window.localStorage.getItem(PWA_SNOOZE_STORAGE_KEY)).toBeTruthy();
    expect(
      screen.queryByRole("dialog", { name: /Instalar aplicativo Desenrola AI/i })
    ).not.toBeInTheDocument();
  });

  it("does not auto-prompt on desktop viewports", () => {
    mockUserAgent(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36",
      1440
    );
    resetPwaInstallStateForTests();

    render(<PwaInstallPrompt />);

    act(() => {
      vi.advanceTimersByTime(2000);
    });

    expect(
      screen.queryByRole("dialog", { name: /Instalar aplicativo Desenrola AI/i })
    ).not.toBeInTheDocument();
  });
});
