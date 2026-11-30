import { expect, it } from "vitest";
import { ExactHistoryLimitError, ExactLine, Money, Quantity, UnitPrice, finalizeLines, sumExactLineHistory, sumMoneyReports } from "./exact-money";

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

it("keeps exact rounding for a canceled history at a half-minor-unit boundary", () => {
  const primes = Array.from({ length: 609 }, (_, index) => index + 101)
    .filter(candidate => Array.from({ length: Math.floor(Math.sqrt(candidate)) - 1 }, (_, index) => index + 2)
      .every(divisor => candidate % divisor !== 0));
  const positive = primes.map(prime => ExactLine.fromDerived(Money.parse("0.01"), Quantity.parse(String(prime)), Quantity.parse("1")));
  const negative = primes.map(prime => ExactLine.fromDerived(Money.parse("0.01"), Quantity.parse(String(prime)), Quantity.parse("-1")));
  const halfMinorUnit = ExactLine.fromPrice(UnitPrice.parse("0.0050"), Quantity.parse("1"));

  expect(primes).toHaveLength(102);
  expect(primes.at(-1)).toBe(709);
  expect(sumExactLineHistory([...positive, ...negative, halfMinorUnit])).toBe("0.01");
  expect(sumExactLineHistory([...positive, ...negative, ExactLine.fromPrice(UnitPrice.parse("-0.0050"), Quantity.parse("1"))])).toBe("-0.01");
  expect(sumExactLineHistory([...negative, ...positive])).toBe("0.00");
  expect(sumExactLineHistory([])).toBe("0.00");
});

it("keeps distinct-denominator cancellation exact at a half-minor-unit boundary", () => {
  const sourceLine = (denominator: number, direction: "1" | "-1") =>
    ExactLine.fromDerived(Money.parse("0.01"), Quantity.parse(String(denominator)), Quantity.parse(direction));
  const telescoping = [sourceLine(101, "1")];
  for (let denominator = 101; denominator < 201; denominator++) {
    telescoping.push(sourceLine(denominator * (denominator + 1), "-1"));
  }
  telescoping.push(sourceLine(201, "-1"));
  telescoping.push(ExactLine.fromPrice(UnitPrice.parse("0.0050"), Quantity.parse("1")));

  expect(sumExactLineHistory(telescoping)).toBe("0.01");
});

it("rounds a safely bounded 301-source exact tie without denominator overflow", () => {
  let state = 1;
  const denominators = [2n];
  let splits = 0;
  while (splits < 300) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    const index = state % denominators.length;
    const denominator = denominators[index]!;
    const product = denominator * (denominator + 1n);
    if (product > 9_000_000_000_000_000n) continue;
    denominators.splice(index, 1, denominator + 1n, product);
    splits++;
  }

  expect(denominators).toHaveLength(301);
  expect(denominators.every(value => value <= 9_000_000_000_000_000n)).toBe(true);
  const lines = denominators.map(denominator => ExactLine.fromDerived(
    Money.parse("0.01"), Quantity.parse(denominator.toString()), Quantity.parse("1"),
  ));
  expect(sumExactLineHistory(lines)).toBe("0.01");
});

it("cancels wide-lcm accepted movement values at an exact half-minor-unit", () => {
  // Verified 16-digit primes; 6M remains below JavaScript's safe-integer limit.
  const multipliers = [
    1000000000100011n, 1000000000100077n, 1000000000100083n, 1000000000100149n,
    1000000000100209n, 1000000000100219n, 1000000000100221n, 1000000000100273n,
    1000000000100279n, 1000000000100363n, 1000000000100371n, 1000000000100411n,
    1000000000100473n, 1000000000100527n, 1000000000100557n, 1000000000100579n,
    1000000000100617n, 1000000000100627n,
  ];
  const movementLines = multipliers.flatMap(multiplier => [
    ExactLine.fromDerived(Money.parse("0.01"), Quantity.parse((2n * multiplier).toString()), Quantity.parse("1")),
    ExactLine.fromDerived(Money.parse("0.01"), Quantity.parse((3n * multiplier).toString()), Quantity.parse("1")),
    ExactLine.fromDerived(Money.parse("0.01"), Quantity.parse((6n * multiplier).toString()), Quantity.parse("-5")),
  ]);
  const halfMinorUnit = ExactLine.fromPrice(UnitPrice.parse("0.0050"), Quantity.parse("1"));

  expect(multipliers.every(multiplier => 6n * multiplier < 9_007_199_254_740_991n)).toBe(true);
  expect(sumExactLineHistory([...movementLines, halfMinorUnit])).toBe("0.01");
});

it("rejects ambiguous fallback work above its fixed digit ceiling", () => {
  const reciprocal = (denominator: number, direction: "1" | "-1") =>
    ExactLine.fromDerived(Money.parse("0.01"), Quantity.parse(String(denominator)), Quantity.parse(direction));
  const lines = Array.from({ length: 400 }, (_, index) => 1_000_000_000_000 + index)
    .flatMap(denominator => [reciprocal(denominator, "1"), reciprocal(denominator, "-1")]);
  lines.push(ExactLine.fromPrice(UnitPrice.parse("0.0050"), Quantity.parse("1")));

  let thrown: unknown;
  try { sumExactLineHistory(lines); } catch (error) { thrown = error; }
  expect(thrown).toBeInstanceOf(ExactHistoryLimitError);
  expect((thrown as Error).message).toBe("Exact history fallback resource limit exceeded");
});

it("stops reading histories at the fixed line ceiling", () => {
  const halfCent = ExactLine.fromPrice(UnitPrice.parse("0.0050"), Quantity.parse("1"));
  let pulled = 0;
  const lines = {
    *[Symbol.iterator]() {
      while (pulled < 100_002) {
        pulled++;
        yield halfCent;
      }
    },
  };

  expect(() => sumExactLineHistory(lines)).toThrow(ExactHistoryLimitError);
  expect(pulled).toBe(100_001);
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
