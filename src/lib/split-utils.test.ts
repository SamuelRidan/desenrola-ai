import { describe, expect, it } from "vitest";
import {
  distributeDifferenceFormatted,
  parseInputToCents,
  rebalanceAfterManualEdit,
  sanitizeCurrencyTyping,
  splitAmountEvenlyFormatted,
  splitCentsEvenly,
} from "@/lib/split-utils";

describe("split-utils", () => {
  it("splits non-divisible amounts in exact integer cents without R$ 0,01 loss", () => {
    const shares = splitCentsEvenly(10000, ["u1", "u2", "u3"]);
    expect(shares).toEqual({ u1: 3334, u2: 3333, u3: 3333 });
    expect(shares.u1 + shares.u2 + shares.u3).toBe(10000);

    const formatted = splitAmountEvenlyFormatted(100, ["u1", "u2", "u3"]);
    expect(formatted).toEqual({
      u1: "33,34",
      u2: "33,33",
      u3: "33,33",
    });
  });

  it("parses both pt-BR comma and dot decimal currency strings accurately", () => {
    expect(parseInputToCents("42,50")).toBe(4250);
    expect(parseInputToCents("42.50")).toBe(4250);
    expect(parseInputToCents("1.234,56")).toBe(123456);
    expect(parseInputToCents("40")).toBe(4000);
    expect(sanitizeCurrencyTyping("42.5")).toBe("42,5");
  });

  it("automatically rebalances unlocked participants when one participant's share is manually edited", () => {
    const { nextAmounts, nextLocked } = rebalanceAfterManualEdit({
      totalCents: 15000,
      selectedUsers: ["samuel", "priscila", "eliane"],
      currentAmounts: {
        samuel: "50,00",
        priscila: "50,00",
        eliane: "50,00",
      },
      editedUserId: "samuel",
      newRawValue: "60,00",
      lockedUsers: new Set(),
    });

    expect(nextLocked.has("samuel")).toBe(true);
    expect(nextAmounts).toEqual({
      samuel: "60,00",
      priscila: "45,00",
      eliane: "45,00",
    });
  });

  it("distributes manual difference cleanly to restore 100% balance", () => {
    const fixed = distributeDifferenceFormatted({
      totalCents: 10000,
      selectedUsers: ["u1", "u2"],
      currentAmounts: { u1: "40,00", u2: "50,00" },
    });

    expect(fixed).toEqual({ u1: "45,00", u2: "55,00" });
  });
});
