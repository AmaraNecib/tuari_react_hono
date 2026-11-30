import { expect, it } from "vitest";
import { ExactLine, Money, Quantity, UnitPrice, finalizeLines, sumExactLineHistory, sumMoneyReports } from "./exact-money";

it("rounds accumulated source history once without document count or int64 result limits", () => {
  const halfCent = ExactLine.fromPrice(UnitPrice.parse("0.0050"), Quantity.parse("1"));
  expect(sumExactLineHistory(Array.from({ length: 10001 }, () => halfCent))).toBe("50.01");
  const maximum = ExactLine.fromTotal(Money.parse("92233720368547758.07"), Quantity.parse("1"));
  expect(sumExactLineHistory([maximum, maximum])).toBe("184467440737095516.14");
  expect(() => finalizeLines([maximum, maximum])).toThrow(/bounds/);
  expect(() => finalizeLines(Array(10001).fill(halfCent))).toThrow(/operations/);
  const negativeHalf = ExactLine.fromPrice(UnitPrice.parse("-0.0050"), Quantity.parse("1"));
  expect(sumExactLineHistory([negativeHalf])).toBe("-0.01");
  expect(sumMoneyReports(["184467440737095516.14", "0.30"])).toBe("184467440737095516.44");
  expect(sumMoneyReports(["-0.01", "1.00"])).toBe("0.99");
  expect(() => sumMoneyReports(["1e2"])).toThrow();
});

it("sums 100 agreed totals with distinct prime source quantities", () => {
  const primes = Array.from({ length: 591 }, (_, index) => index + 101)
    .filter(candidate => Array.from({ length: Math.floor(Math.sqrt(candidate)) - 1 }, (_, index) => index + 2)
      .every(divisor => candidate % divisor !== 0));
  const lines = primes.map(prime => ExactLine.fromDerived(
    Money.parse("10000.00"),
    Quantity.parse(String(prime)),
    Quantity.parse("1"),
  ));

  expect(primes).toHaveLength(100);
  expect(primes.at(-1)).toBe(691);
  expect(sumExactLineHistory(lines)).toBe("3440.86");
});
