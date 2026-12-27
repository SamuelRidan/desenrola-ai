import { describe, expect, it } from "vitest";
import {
  filterTransactionsList,
  isTransactionAssignedToUser,
  isTransactionMissingBuyer,
  type FilterableTransaction,
} from "./transaction-filters";

const SAMPLE_TXS: FilterableTransaction[] = [
  {
    id: "tx-samuel",
    description: "UBER *TRIP",
    alias: "Uber Trabalho",
    amount: 42,
    type: "purchase",
    card_holder: "SAMUEL SOUZA RIDAN",
    transaction_assignments: [{ user_id: "u-samuel", share_amount: 42 }],
  },
  {
    id: "tx-unassigned",
    description: "SUPERMERCADO EXTRA",
    alias: null,
    amount: 180,
    type: "purchase",
    card_holder: "RENATA R R RIDAN",
    transaction_assignments: [],
  },
  {
    id: "tx-partial-split",
    description: "IFOOD",
    alias: "Jantar",
    amount: 100,
    type: "purchase",
    card_holder: "SAMUEL SOUZA RIDAN",
    // Divisão incompleta: só R$ 50 de R$ 100 foi atribuído até agora
    transaction_assignments: [{ user_id: "u-renata", share_amount: 50 }],
  },
  {
    id: "tx-payment",
    description: "PAGAMENTO FATURA",
    alias: null,
    amount: 500,
    type: "payment",
    card_holder: null,
    transaction_assignments: [],
  },
  {
    id: "tx-refund",
    description: "ESTORNO LOJA",
    alias: null,
    amount: -30,
    type: "refund",
    card_holder: "SAMUEL SOUZA RIDAN",
    transaction_assignments: [],
  },
];

describe("transaction-filters (Quem comprou? & Falta definir quem comprou)", () => {
  it("identifica lançamentos sem comprador incluindo divisões parciais incompletas, ignorando pagamentos e estornos", () => {
    expect(isTransactionMissingBuyer(SAMPLE_TXS[0])).toBe(false); // 100% atribuído
    expect(isTransactionMissingBuyer(SAMPLE_TXS[1])).toBe(true); // 0% atribuído
    expect(isTransactionMissingBuyer(SAMPLE_TXS[2])).toBe(true); // 50% atribuído (falta definir metade)
    expect(isTransactionMissingBuyer(SAMPLE_TXS[3])).toBe(false); // payment
    expect(isTransactionMissingBuyer(SAMPLE_TXS[4])).toBe(false); // estorno negativo
  });

  it("alternar entre uma pessoa, 'Falta definir quem comprou' e 'Todos' nunca trava nem zera a lista indevidamente", () => {
    // 1. Filtra por Samuel
    const onlySamuel = filterTransactionsList(SAMPLE_TXS, {
      search: "",
      selectedCardHolder: "all",
      selectedAssignedUser: "u-samuel",
    });
    expect(onlySamuel.map((t) => t.id)).toEqual(["tx-samuel"]);

    // 2. Troca direto para "Falta definir quem comprou" (estado unificado "unassigned")
    const missing = filterTransactionsList(SAMPLE_TXS, {
      search: "",
      selectedCardHolder: "all",
      selectedAssignedUser: "unassigned",
    });
    expect(missing.map((t) => t.id)).toEqual(["tx-unassigned", "tx-partial-split"]);

    // 3. Troca direto de "Falta definir" para Renata
    const onlyRenata = filterTransactionsList(SAMPLE_TXS, {
      search: "",
      selectedCardHolder: "all",
      selectedAssignedUser: "u-renata",
    });
    expect(onlyRenata.map((t) => t.id)).toEqual(["tx-partial-split"]);
    expect(isTransactionAssignedToUser(SAMPLE_TXS[2], "u-renata")).toBe(true);

    // 4. Volta para "Todos" (limpar filtros)
    const all = filterTransactionsList(SAMPLE_TXS, {
      search: "",
      selectedCardHolder: "all",
      selectedAssignedUser: "all",
    });
    expect(all).toHaveLength(SAMPLE_TXS.length);
  });

  it("combina busca por apelido/descrição e titular do cartão e restaura tudo ao limpar filtros", () => {
    const filtered = filterTransactionsList(SAMPLE_TXS, {
      search: "jantar",
      selectedCardHolder: "SAMUEL SOUZA RIDAN",
      selectedAssignedUser: "unassigned",
    });
    expect(filtered.map((t) => t.id)).toEqual(["tx-partial-split"]);

    const cleared = filterTransactionsList(SAMPLE_TXS, {
      search: "",
      selectedCardHolder: "all",
      selectedAssignedUser: "all",
    });
    expect(cleared).toHaveLength(5);
  });
});
