import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AssignTransactionDialog from "@/components/AssignTransactionDialog";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => Promise.resolve({ data: [], error: null }),
      }),
      delete: () => ({
        eq: () => Promise.resolve({ error: null }),
      }),
      insert: () => Promise.resolve({ error: null }),
    }),
  },
}));

vi.mock("@/hooks/useProfiles", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/useProfiles")>();
  return {
    ...actual,
    useProfiles: () => ({
      profiles: [
        { user_id: "u1", full_name: "Samuel Ridan", avatar_url: null },
        { user_id: "u2", full_name: "Priscila R", avatar_url: null },
        { user_id: "u3", full_name: "Eliane T", avatar_url: null },
      ],
      userColorMap: {},
      profileMap: {
        u1: "Samuel Ridan",
        u2: "Priscila R",
        u3: "Eliane T",
      },
      avatarMap: {},
      isLoading: false,
    }),
  };
});

describe("AssignTransactionDialog UX", () => {
  beforeEach(() => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 1024,
    });
  });

  it("opens directly in split mode when initialMode='split', lets full rows be clicked, splits 100/3 without cent error, and auto-rebalances edits", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <AssignTransactionDialog
          open={true}
          onOpenChange={() => {}}
          transaction={{
            id: "tx-1",
            amount: 100,
            description: "Supermercado",
            initialMode: "split",
          }}
        />
      </QueryClientProvider>
    );

    expect(screen.getByRole("heading", { name: /Dividir compra/i })).toBeInTheDocument();

    // Click anywhere on each person's row (not just avatar!)
    fireEvent.click(screen.getByRole("checkbox", { name: /Dividir com Samuel Ridan/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Dividir com Priscila R/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Dividir com Eliane T/i }));

    const samuelInput = screen.getByLabelText("Valor de Samuel Ridan") as HTMLInputElement;
    const priscilaInput = screen.getByLabelText("Valor de Priscila R") as HTMLInputElement;
    const elianeInput = screen.getByLabelText("Valor de Eliane T") as HTMLInputElement;

    // Exact cent split: 33,34 + 33,33 + 33,33 = 100,00 (100% dividido!)
    expect(samuelInput.value).toBe("33,34");
    expect(priscilaInput.value).toBe("33,33");
    expect(elianeInput.value).toBe("33,33");
    expect(screen.getByText(/100% dividido/i)).toBeInTheDocument();

    // Edit Samuel to 40,00 -> Priscila and Eliane auto-rebalance to 30,00 each!
    fireEvent.change(samuelInput, { target: { value: "40,00" } });
    expect(priscilaInput.value).toBe("30,00");
    expect(elianeInput.value).toBe("30,00");
    expect(screen.getByText(/100% dividido/i)).toBeInTheDocument();
  });
});
