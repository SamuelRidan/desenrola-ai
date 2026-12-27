import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Navigate, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AppLayout from "@/components/AppLayout";
import { resetPwaInstallStateForTests } from "@/hooks/usePwaInstall";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    profile: { full_name: "Samuel Ridan", avatar_url: null },
    role: "admin",
    user: { id: "user-1" },
    session: { user: { id: "user-1" } },
    loading: false,
    signOut: vi.fn(),
  }),
}));

vi.mock("@/components/UserPhotosDialog", () => ({
  default: () => null,
}));

function mockIosStandalone(standalone: boolean) {
  Object.defineProperty(window.navigator, "userAgent", {
    configurable: true,
    value:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  });
  Object.defineProperty(window.navigator, "standalone", {
    configurable: true,
    value: standalone,
  });
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: standalone && query === "(display-mode: standalone)",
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

describe("AppLayout iOS safe-area & default Transactions route", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockIosStandalone(true);
    resetPwaInstallStateForTests();
  });

  it("redirects root path '/' directly to '/transacoes'", () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="/" element={<Navigate to="/transacoes" replace />} />
          <Route
            path="/transacoes"
            element={
              <AppLayout>
                <div data-testid="transactions-screen">Tela de Transações</div>
              </AppLayout>
            }
          />
        </Routes>
      </MemoryRouter>
    );

    expect(screen.getByTestId("transactions-screen")).toBeInTheDocument();
  });

  it("applies iOS standalone safe-area padding to mobile header and opens/closes hamburger drawer", () => {
    render(
      <MemoryRouter initialEntries={["/transacoes"]}>
        <AppLayout>
          <div>Conteúdo</div>
        </AppLayout>
      </MemoryRouter>
    );

    const openMenuBtn = screen.getByRole("button", { name: /Abrir menu/i });
    const header = openMenuBtn.closest("header");
    expect(header).toHaveClass("mobile-header-safe");
    expect(header).toHaveClass("ios-device");
    expect(header).toHaveClass("ios-standalone");

    // Open mobile drawer
    fireEvent.click(openMenuBtn);

    const closeMenuBtn = screen.getByRole("button", { name: /Fechar menu/i });
    expect(closeMenuBtn).toBeInTheDocument();

    // Verify Transações is available and Painel points to /painel
    const painelLinks = screen.getAllByRole("link", { name: /Painel/i });
    expect(painelLinks[0]).toHaveAttribute("href", "/painel");

    // Close mobile drawer
    fireEvent.click(closeMenuBtn);
    expect(
      screen.queryByRole("button", { name: /Fechar menu/i })
    ).not.toBeInTheDocument();
  });
});
