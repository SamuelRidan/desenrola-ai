import { describe, it, expect } from "vitest";
import {
  buildBatchSuggestions,
  extractInstallmentSearchPattern,
  firstTokenOf,
  matchCardHolderToProfile,
  normalizeMerchant,
  pickBestSingleInstallmentCandidate,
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

  describe("parcelas diferentes na MESMA loja", () => {
    const run = (currentTxs: StatementTransactionRow[], historyTxs: HistoryTransactionInput[]) =>
      buildBatchSuggestions({
        currentTransactions: currentTxs,
        historyTransactions: historyTxs,
        statementLabels: {},
        validations: [],
        profileMap: PROFILES,
        currentUserId: "u-samuel",
        isAdmin: true,
      });

    const tx = (id: string, description: string, amount: number): StatementTransactionRow => ({
      id,
      description,
      alias: null,
      amount,
      statement_id: "stmt-cur",
      transaction_assignments: [],
    });

    const hist = (
      id: string,
      description: string,
      amount: number,
      alias: string,
      user: string,
      distance = 1
    ): HistoryTransactionInput => ({
      id,
      description,
      alias,
      amount,
      statement_id: `stmt-prev-${distance}`,
      distance,
      transaction_assignments: [{ user_id: user, share_amount: amount }],
    });

    it("cada compra recebe o apelido da sua própria cadeia de parcelas (mesmo total, valores diferentes)", () => {
      const res = run(
        [tx("tv", "MAGAZINE LUIZA PARC 03/10", 350), tx("geladeira", "MAGAZINE LUIZA PARC 05/10", 280)],
        [
          hist("h-tv", "MAGAZINE LUIZA PARC 02/10", 350, "TV Sala", "u-samuel"),
          hist("h-gel", "MAGAZINE LUIZA PARC 04/10", 280, "Geladeira", "u-renata"),
        ]
      );
      const tv = res.suggestions.find((s) => s.txId === "tv")!;
      const gel = res.suggestions.find((s) => s.txId === "geladeira")!;
      expect(tv.suggestedAlias).toBe("TV Sala");
      expect(tv.users.map((u) => u.userId)).toEqual(["u-samuel"]);
      expect(gel.suggestedAlias).toBe("Geladeira");
      expect(gel.users.map((u) => u.userId)).toEqual(["u-renata"]);
    });

    it("mesmo valor e mesmo total: a sequência de parcelas decide (4/10 → 3/10, 3/10 → 2/10)", () => {
      const res = run(
        [tx("a", "LOJA X PARC 04/10", 100), tx("b", "LOJA X PARC 03/10", 100)],
        [
          hist("h-a", "LOJA X PARC 03/10", 100, "Compra A", "u-samuel"),
          hist("h-b", "LOJA X PARC 02/10", 100, "Compra B", "u-renata"),
        ]
      );
      expect(res.suggestions.find((s) => s.txId === "a")!.suggestedAlias).toBe("Compra A");
      expect(res.suggestions.find((s) => s.txId === "b")!.suggestedAlias).toBe("Compra B");
    });

    it("não herda apelido de outra compra parcelada da loja quando a parcela anterior não existe", () => {
      const res = run(
        [tx("nova", "MAGAZINE LUIZA PARC 02/12", 199.9)],
        [hist("h-outra", "MAGAZINE LUIZA PARC 06/10", 350, "TV Sala", "u-samuel")]
      );
      const all = [...res.suggestions, ...res.notFound];
      const nova = all.find((s) => s.txId === "nova")!;
      expect(nova.suggestedAlias).toBeNull();
      expect(nova.source).not.toBe("installment");
    });

    it("1ª parcela de uma compra nova não herda apelido de outra compra parcelada da mesma loja", () => {
      const res = run(
        [tx("nova", "MAGAZINE LUIZA PARC 01/10", 350)],
        [hist("h-outra", "MAGAZINE LUIZA PARC 03/10", 350, "TV Sala", "u-samuel")]
      );
      const nova = [...res.suggestions, ...res.notFound].find((s) => s.txId === "nova")!;
      expect(nova.suggestedAlias).toBeNull();
      expect(nova.confidence).toBeLessThan(60);
    });

    it("dois lançamentos atuais não podem usar a mesma parcela anterior", () => {
      const res = run(
        [tx("a", "LOJA Y PARC 02/05", 80), tx("b", "LOJA Y PARC 02/05", 80)],
        [hist("h-1", "LOJA Y PARC 01/05", 80, "Fone", "u-samuel")]
      );
      const aliases = res.suggestions.map((s) => s.suggestedAlias).filter(Boolean);
      expect(aliases).toEqual(["Fone"]);
    });

    it("desempata pelo titular do cartão (card_holder) quando duas compras na mesma loja têm mesma parcela e mesmo valor", () => {
      const res = run(
        [
          { ...tx("sam", "AMAZON PARC 03/10", 150), card_holder: "SAMUEL SOUZA RIDAN" },
          { ...tx("ren", "AMAZON PARC 03/10", 150), card_holder: "RENATA R R RIDAN" },
        ],
        [
          { ...hist("h-sam", "AMAZON PARC 02/10", 150, "Monitor", "u-samuel"), card_holder: "SAMUEL SOUZA RIDAN" },
          { ...hist("h-ren", "AMAZON PARC 02/10", 150, "Kindle", "u-renata"), card_holder: "RENATA R R RIDAN" },
        ]
      );
      expect(res.suggestions.find((s) => s.txId === "sam")!.suggestedAlias).toBe("Monitor");
      expect(res.suggestions.find((s) => s.txId === "ren")!.suggestedAlias).toBe("Kindle");
    });

    it("busca apelido em mês mais antigo apenas se for a mesma cadeia", () => {
      const res = run(
        [tx("tv", "MAGAZINE LUIZA PARC 04/10", 350)],
        [
          { ...hist("h-tv-1", "MAGAZINE LUIZA PARC 03/10", 350, "", "u-samuel", 1), alias: null },
          hist("h-outra-2", "MAGAZINE LUIZA PARC 05/10", 350, "Geladeira", "u-renata", 2),
          hist("h-tv-2", "MAGAZINE LUIZA PARC 02/10", 350, "TV Sala", "u-samuel", 2),
        ]
      );
      expect(res.suggestions.find((s) => s.txId === "tv")!.suggestedAlias).toBe("TV Sala");
    });
  });

  describe('estabelecimento real "MP *37551516S PARC ... RIO DE JANEI"', () => {
    const run = (currentTxs: StatementTransactionRow[], historyTxs: HistoryTransactionInput[]) =>
      buildBatchSuggestions({
        currentTransactions: currentTxs,
        historyTransactions: historyTxs,
        statementLabels: { "stmt-prev-1": "Nov/2026 · Cartão", "stmt-prev-2": "Out/2026 · Cartão" },
        validations: [],
        profileMap: PROFILES,
        currentUserId: "u-samuel",
        isAdmin: true,
      });

    it("preserva o código 37551516S na normalização e extrai o prefixo antes de PARC para busca no banco", () => {
      const desc = "MP *37551516S PARC 04/10 RIO DE JANEI";
      const key = normalizeMerchant(desc);
      expect(key).toBe("37551516S RIO DE JANEI");
      expect(firstTokenOf(key)).toBe("37551516S");
      expect(extractInstallmentSearchPattern(desc)).toBe("MP *37551516S");
    });

    it("separa corretamente múltiplas compras com início 'MP *37551516S PARC' (lote e recuperação individual)", () => {
      const currentTxs: StatementTransactionRow[] = [
        {
          id: "mp-c1",
          description: "MP *37551516S PARC 04/10 RIO DE JANEI",
          alias: null,
          amount: 185.0,
          statement_id: "stmt-cur",
          transaction_assignments: [],
        },
        {
          id: "mp-c2",
          description: "MP *37551516S PARC 02/10 RIO DE JANEI",
          alias: null,
          amount: 92.5,
          statement_id: "stmt-cur",
          transaction_assignments: [],
        },
        {
          id: "mp-c3",
          description: "MP *37551516S PARC 04/10 RIO DE JANEI",
          alias: null,
          amount: 310.0,
          statement_id: "stmt-cur",
          transaction_assignments: [],
        },
        {
          id: "mp-nova",
          description: "MP *37551516S PARC 01/06 RIO DE JANEI",
          alias: null,
          amount: 185.0,
          statement_id: "stmt-cur",
          transaction_assignments: [],
        },
      ];

      const historyTxs: HistoryTransactionInput[] = [
        {
          id: "h-mp-c1",
          description: "MP *37551516S PARC 03/10 RIO DE JANEI",
          alias: "Compra 1 (10x 185)",
          amount: 185.0,
          statement_id: "stmt-prev-1",
          distance: 1,
          transaction_assignments: [{ user_id: "u-renata", share_amount: 185.0 }],
        },
        {
          id: "h-mp-c2",
          description: "MP *37551516S PARC 01/10 RIO DE JANEI",
          alias: "Compra 2 (10x 92,50)",
          amount: 92.5,
          statement_id: "stmt-prev-1",
          distance: 1,
          transaction_assignments: [{ user_id: "u-renata", share_amount: 92.5 }],
        },
        {
          id: "h-mp-c3",
          description: "MP *37551516S PARC 03/10 RIO DE JANEI",
          alias: "Compra 3 (10x 310)",
          amount: 310.0,
          statement_id: "stmt-prev-1",
          distance: 1,
          transaction_assignments: [{ user_id: "u-samuel", share_amount: 310.0 }],
        },
      ];

      // 1) Recuperação em lote
      const batch = run(currentTxs, historyTxs);
      const allBatch = [...batch.suggestions, ...batch.notFound];
      expect(allBatch.find((s) => s.txId === "mp-c1")!.suggestedAlias).toBe("Compra 1 (10x 185)");
      expect(allBatch.find((s) => s.txId === "mp-c2")!.suggestedAlias).toBe("Compra 2 (10x 92,50)");
      expect(allBatch.find((s) => s.txId === "mp-c3")!.suggestedAlias).toBe("Compra 3 (10x 310)");
      // 1ª parcela nova no mesmo estabelecimento e mesmo valor (185) NÃO pode copiar apelido da outra compra
      expect(allBatch.find((s) => s.txId === "mp-nova")!.suggestedAlias).toBeNull();

      // 2) Modal individual ("Recuperar Histórico") para cada parcela
      const single1 = pickBestSingleInstallmentCandidate(currentTxs[0], historyTxs);
      expect(single1.alias).toBe("Compra 1 (10x 185)");
      const single2 = pickBestSingleInstallmentCandidate(currentTxs[1], historyTxs);
      expect(single2.alias).toBe("Compra 2 (10x 92,50)");
      const single3 = pickBestSingleInstallmentCandidate(currentTxs[2], historyTxs);
      expect(single3.alias).toBe("Compra 3 (10x 310)");
      const singleNova = pickBestSingleInstallmentCandidate(currentTxs[3], historyTxs);
      expect(singleNova.best).toBeNull();
      expect(singleNova.alias).toBeNull();
    });

    it("duas compras 'MP *37551516S PARC' de MESMO valor em meses diferentes: a sem apelido não rouba o apelido da outra", () => {
      const currentTxs: StatementTransactionRow[] = [
        {
          id: "mp-04-10",
          description: "MP *37551516S PARC 04/10 RIO DE JANEI",
          alias: null,
          amount: 150,
          statement_id: "stmt-cur",
          transaction_assignments: [],
        },
        {
          id: "mp-02-10",
          description: "MP *37551516S PARC 02/10 RIO DE JANEI",
          alias: null,
          amount: 150,
          statement_id: "stmt-cur",
          transaction_assignments: [],
        },
      ];
      const historyTxs: HistoryTransactionInput[] = [
        {
          id: "h-03-10",
          description: "MP *37551516S PARC 03/10 RIO DE JANEI",
          alias: "Presente Aniversário",
          amount: 150,
          statement_id: "stmt-prev-1",
          distance: 1,
          transaction_assignments: [{ user_id: "u-renata", share_amount: 150 }],
        },
        {
          id: "h-01-10",
          description: "MP *37551516S PARC 01/10 RIO DE JANEI",
          alias: null,
          amount: 150,
          statement_id: "stmt-prev-1",
          distance: 1,
          transaction_assignments: [{ user_id: "u-samuel", share_amount: 150 }],
        },
      ];

      const batch = run(currentTxs, historyTxs);
      expect(batch.suggestions.find((s) => s.txId === "mp-04-10")!.suggestedAlias).toBe("Presente Aniversário");
      expect(batch.suggestions.find((s) => s.txId === "mp-02-10")!.suggestedAlias).toBeNull();

      const single02 = pickBestSingleInstallmentCandidate(currentTxs[1], historyTxs);
      expect(single02.best?.id).toBe("h-01-10");
      expect(single02.alias).toBeNull();
    });

    it("não confunde 'MP *37551516S PARC 04/10 RIO DE JANEI' com outro vendedor 'MP *99887766S PARC 04/10 RIO DE JANEI' de mesmo valor", () => {
      const currentTxs: StatementTransactionRow[] = [
        {
          id: "mp-3755",
          description: "MP *37551516S PARC 04/10 RIO DE JANEI",
          alias: null,
          amount: 200,
          statement_id: "stmt-cur",
          transaction_assignments: [],
        },
        {
          id: "mp-outro",
          description: "MP *99887766S PARC 04/10 RIO DE JANEI",
          alias: null,
          amount: 200,
          statement_id: "stmt-cur",
          transaction_assignments: [],
        },
      ];
      const historyTxs: HistoryTransactionInput[] = [
        {
          id: "h-3755",
          description: "MP *37551516S PARC 03/10 RIO DE JANEI",
          alias: "Apelido 37551516S",
          amount: 200,
          statement_id: "stmt-prev-1",
          distance: 1,
          transaction_assignments: [{ user_id: "u-samuel", share_amount: 200 }],
        },
      ];

      const batch = run(currentTxs, historyTxs);
      const allBatch = [...batch.suggestions, ...batch.notFound];
      expect(allBatch.find((s) => s.txId === "mp-3755")!.suggestedAlias).toBe("Apelido 37551516S");
      expect(allBatch.find((s) => s.txId === "mp-outro")!.suggestedAlias).toBeNull();

      const singleOutro = pickBestSingleInstallmentCandidate(currentTxs[1], historyTxs);
      expect(singleOutro.best).toBeNull();
      expect(singleOutro.alias).toBeNull();
    });

    it("mantém a cadeia mesmo quando a 10ª parcela trunca 1 caractere da cidade no final ('RIO DE JANE')", () => {
      const target = {
        id: "mp-10",
        description: "MP *37551516S PARC 10/10 RIO DE JANE",
        alias: null,
        amount: 185,
        statement_id: "stmt-cur",
        transaction_assignments: [],
      };
      const historyTxs: HistoryTransactionInput[] = [
        {
          id: "h-09",
          description: "MP *37551516S PARC 09/10 RIO DE JANEI",
          alias: "Compra 10x",
          amount: 185,
          statement_id: "stmt-prev-1",
          distance: 1,
          transaction_assignments: [{ user_id: "u-renata", share_amount: 185 }],
        },
      ];

      const batch = run([target], historyTxs);
      expect(batch.suggestions[0].suggestedAlias).toBe("Compra 10x");
      expect(pickBestSingleInstallmentCandidate(target, historyTxs).alias).toBe("Compra 10x");
    });
  });
});
