import { describe, it, expect } from "vitest";
import {
  buildBatchSuggestions,
  matchCardHolderToProfile,
  scaleShares,
  type HistoryTransactionInput,
  type StatementTransactionRow,
} from "./batch-recover";

const PROFILES: Record<string, string> = {
  "u-samuel": "Samuel Souza Ridan",
  "u-renata": "Renata Rodrigues Ridan",
};

describe("batch-recover", () => {
  it("scaleShares ajusta centavos sem perder o total", () => {
    const res = scaleShares(
      [
        { user_id: "u-samuel", share_amount: 50 },
        { user_id: "u-renata", share_amount: 50 },
      ],
      100.01
    );
    expect(res).toEqual([
      { userId: "u-samuel", share: 50.01 },
      { userId: "u-renata", share: 50 },
    ]);
    expect(res.reduce((s, r) => s + r.share, 0)).toBeCloseTo(100.01, 2);
  });

  it("usuário comum não vê lançamento já 100% atribuído a outra pessoa, nem quando havia sugestão anterior", () => {
    const currentTxs: StatementTransactionRow[] = [
      {
        id: "tx-resolved",
        description: "AMAZON BR",
        alias: "Compra Amazon",
        amount: 200,
        card_holder: "RENATA R R RIDAN",
        statement_id: "stmt-cur",
        transaction_assignments: [{ user_id: "u-samuel", share_amount: 200 }],
      },
    ];
    const historyTxs: HistoryTransactionInput[] = [
      {
        id: "h-amz",
        description: "AMAZON BR",
        alias: "Compra Amazon",
        amount: 200,
        statement_id: "stmt-prev",
        distance: 1,
        transaction_assignments: [{ user_id: "u-renata", share_amount: 200 }],
      },
    ];
    const validations = [
      {
        transaction_id: "tx-resolved",
        user_id: "u-renata",
        status: "rejected" as const,
        validated_at: "2026-12-25T10:00:00Z",
      },
    ];

    const renataView = buildBatchSuggestions({
      currentTransactions: currentTxs,
      historyTransactions: historyTxs,
      statementLabels: { "stmt-prev": "Nov/2026 · Nubank" },
      validations,
      profileMap: PROFILES,
      currentUserId: "u-renata",
      isAdmin: false,
    });
    expect(renataView.suggestions).toHaveLength(0);

    // Admin continua vendo para auditoria da recusa
    const adminView = buildBatchSuggestions({
      currentTransactions: currentTxs,
      historyTransactions: historyTxs,
      statementLabels: { "stmt-prev": "Nov/2026 · Nubank" },
      validations,
      profileMap: PROFILES,
      currentUserId: "u-samuel",
      isAdmin: true,
    });
    expect(adminView.suggestions).toHaveLength(1);
    expect(adminView.suggestions[0].rejections).toHaveLength(1);
    expect(adminView.suggestions[0].isFullyAssigned).toBe(true);
  });

  it("identifica sugestão pelo titular do cartão (card_holder) quando ainda não há histórico da loja", () => {
    const currentTxs: StatementTransactionRow[] = [
      {
        id: "tx-new-store",
        description: "LOJA NOVA LTDA",
        alias: null,
        amount: 89.9,
        card_holder: "RENATA R R RIDAN",
        statement_id: "stmt-cur",
        transaction_assignments: [],
      },
    ];

    const renataView = buildBatchSuggestions({
      currentTransactions: currentTxs,
      historyTransactions: [],
      statementLabels: {},
      validations: [],
      profileMap: PROFILES,
      currentUserId: "u-renata",
      isAdmin: false,
    });
    expect(renataView.suggestions).toHaveLength(1);
    expect(renataView.suggestions[0].source).toBe("holder");
    expect(renataView.suggestions[0].myShare).toBe(89.9);
  });

  it("matchCardHolderToProfile identifica o titular pelo primeiro nome único mesmo com sobrenome compartilhado", () => {
    expect(matchCardHolderToProfile("RENATA R R RIDAN", PROFILES)).toBe("u-renata");
    expect(matchCardHolderToProfile("SAMUEL SOUZA RIDAN", PROFILES)).toBe("u-samuel");
    expect(matchCardHolderToProfile("CARLOS RIDAN", PROFILES)).toBeNull();
  });

  it("usuário comum vê apenas suas próprias sugestões e status de validação, enquanto ADMIN vê de todos", () => {
    const currentTxs: StatementTransactionRow[] = [
      {
        id: "tx-uber",
        description: "UBER *TRIP",
        alias: null,
        amount: 45,
        card_holder: "SAMUEL SOUZA RIDAN",
        statement_id: "stmt-cur",
        transaction_assignments: [],
      },
      {
        id: "tx-farmacia",
        description: "DROGASIL PARC 02/03",
        alias: null,
        amount: 120,
        card_holder: "RENATA R R RIDAN",
        statement_id: "stmt-cur",
        transaction_assignments: [],
      },
      {
        id: "tx-ifood",
        description: "IFD*IFOOD CLUB",
        alias: null,
        amount: 100,
        card_holder: "SAMUEL SOUZA RIDAN",
        statement_id: "stmt-cur",
        transaction_assignments: [{ user_id: "u-samuel", share_amount: 50 }],
      },
    ];

    const historyTxs: HistoryTransactionInput[] = [
      {
        id: "h-uber",
        description: "UBER *TRIP",
        alias: "Uber trabalho",
        amount: 40,
        statement_id: "stmt-prev",
        distance: 1,
        transaction_assignments: [{ user_id: "u-samuel", share_amount: 40 }],
      },
      {
        id: "h-farmacia",
        description: "DROGASIL PARC 01/03",
        alias: "Remédio",
        amount: 120,
        statement_id: "stmt-prev",
        distance: 1,
        transaction_assignments: [{ user_id: "u-renata", share_amount: 120 }],
      },
      {
        id: "h-ifood",
        description: "IFD*IFOOD CLUB",
        alias: "iFood casa",
        amount: 80,
        statement_id: "stmt-prev",
        distance: 1,
        transaction_assignments: [
          { user_id: "u-samuel", share_amount: 40 },
          { user_id: "u-renata", share_amount: 40 },
        ],
      },
    ];

    const validations = [
      {
        transaction_id: "tx-farmacia",
        user_id: "u-renata",
        status: "rejected" as const,
        validated_at: "2026-12-25T10:00:00Z",
      },
      {
        transaction_id: "tx-ifood",
        user_id: "u-samuel",
        status: "confirmed" as const,
        validated_at: "2026-12-25T10:05:00Z",
      },
    ];

    // Visão da Renata (usuária comum): NÃO vê Uber (que é só do Samuel), vê Farmácia (recusada por ela) e iFood (sua metade pendente)
    const renataView = buildBatchSuggestions({
      currentTransactions: currentTxs,
      historyTransactions: historyTxs,
      statementLabels: { "stmt-prev": "Nov/2026 · Nubank" },
      validations,
      profileMap: PROFILES,
      currentUserId: "u-renata",
      isAdmin: false,
    });

    expect(renataView.suggestions.map((s) => s.txId).sort()).toEqual(["tx-farmacia", "tx-ifood"]);
    const renataFarmacia = renataView.suggestions.find((s) => s.txId === "tx-farmacia")!;
    expect(renataFarmacia.myValidation).toBe("rejected");
    const renataIfood = renataView.suggestions.find((s) => s.txId === "tx-ifood")!;
    expect(renataIfood.myShare).toBe(50);
    expect(renataIfood.myValidation).toBe("pending");

    // Visão do Admin: vê TODAS (Uber, Farmácia, iFood) com o status de validação de cada usuário
    const adminView = buildBatchSuggestions({
      currentTransactions: currentTxs,
      historyTransactions: historyTxs,
      statementLabels: { "stmt-prev": "Nov/2026 · Nubank" },
      validations,
      profileMap: PROFILES,
      currentUserId: "u-samuel",
      isAdmin: true,
    });

    expect(adminView.suggestions.map((s) => s.txId).sort()).toEqual(["tx-farmacia", "tx-ifood", "tx-uber"]);
    const adminFarmacia = adminView.suggestions.find((s) => s.txId === "tx-farmacia")!;
    expect(adminFarmacia.overallValidation).toBe("rejected");
    expect(adminFarmacia.users[0].validationStatus).toBe("rejected");

    const adminIfood = adminView.suggestions.find((s) => s.txId === "tx-ifood")!;
    expect(adminIfood.overallValidation).toBe("partial");
    expect(adminIfood.users.find((u) => u.userId === "u-samuel")?.validationStatus).toBe("confirmed");
    expect(adminIfood.users.find((u) => u.userId === "u-renata")?.validationStatus).toBe("pending");
  });
});
