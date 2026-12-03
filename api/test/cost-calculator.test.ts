import assert from "node:assert/strict";
import { describe, type TestContext } from "node:test";
import { costCalculator, costTest as test } from "./cost-module.ts";
import { delivery, reading } from "./fixtures.ts";

function assertClose(actual: number, expected: number): void {
  assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} should be close to ${expected}`);
}

function useUTC(t: TestContext): void {
  const previous = process.env.TZ;
  process.env.TZ = "UTC";
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
}

describe("cost calculator consumption and refill maths", { concurrency: false }, () => {
  for (const readings of [[], [reading("only", "2024-01-01T12:00:00Z", 100)]]) {
    test(`daily consumption needs two readings (${readings.length} supplied)`, () => {
      assert.deepEqual(costCalculator!.calculateDailyConsumption(readings, []), []);
      assert.deepEqual(costCalculator!.calculateDailyConsumptionFilled(readings, []), []);
    });
  }

  test("sorts readings, uses the previous market price, and does not mutate inputs", () => {
    const readings = [
      reading("last", "2024-01-03T12:00:00Z", 85, "9.00"),
      reading("first", "2024-01-01T12:00:00Z", 100, "2.00"),
      reading("middle", "2024-01-02T12:00:00Z", 90, "3.00"),
    ];
    const deliveries = [delivery("future", "2024-02-01T00:00:00Z", 100, "8.00")];
    const originalReadings = structuredClone(readings);
    const originalDeliveries = structuredClone(deliveries);

    assert.deepEqual(costCalculator!.calculateDailyConsumption(readings, deliveries), [
      { date: "2024-01-02", gallonsUsed: 10, cost: 20, pricePerGallon: 2 },
      { date: "2024-01-03", gallonsUsed: 5, cost: 15, pricePerGallon: 3 },
    ]);
    assert.deepEqual(readings, originalReadings);
    assert.deepEqual(deliveries, originalDeliveries);
  });

  test("ignores flat levels and refill jumps, then resumes measuring drops", () => {
    const readings = [
      reading("a", "2024-01-01T12:00:00Z", 100),
      reading("b", "2024-01-02T12:00:00Z", 100),
      reading("refill", "2024-01-03T12:00:00Z", 200),
      reading("d", "2024-01-04T12:00:00Z", 190),
    ];
    assert.deepEqual(costCalculator!.calculateDailyConsumption(readings, []), [
      { date: "2024-01-04", gallonsUsed: 10, cost: 25, pricePerGallon: 2.5 },
    ]);
  });

  test("blends deliveries by gallons rather than averaging prices or using FIFO", () => {
    const readings = [
      reading("initial", "2024-01-01T12:00:00Z", 100, "9.00"),
      reading("used", "2024-01-02T12:00:00Z", 50, "9.00"),
      reading("refill", "2024-01-03T12:00:00Z", 150, "9.00"),
      reading("latest", "2024-01-04T12:00:00Z", 125, "9.00"),
    ];
    const deliveries = [
      delivery("second", "2024-01-03T06:00:00Z", 100, "4.00"),
      delivery("first", "2024-01-01T06:00:00Z", 100, "2.00"),
    ];
    const originalDeliveries = structuredClone(deliveries);
    const actual = costCalculator!.calculateDailyConsumption(readings, deliveries);

    assert.equal(actual.length, 2);
    assert.deepEqual(actual[0], { date: "2024-01-02", gallonsUsed: 50, cost: 100, pricePerGallon: 2 });
    assert.equal(actual[1].gallonsUsed, 25);
    assertClose(actual[1].pricePerGallon, 10 / 3); // (50 * $2 + 100 * $4) / 150
    assertClose(actual[1].cost, 250 / 3);
    assert.deepEqual(deliveries, originalDeliveries);
  });

  test("seeds existing inventory from market price before the first recorded delivery", () => {
    const actual = costCalculator!.calculateDailyConsumption([
      reading("initial", "2024-01-01T12:00:00Z", 100, "2.00"),
      reading("refill", "2024-01-02T12:00:00Z", 200, "8.00"),
      reading("latest", "2024-01-03T12:00:00Z", 180, "8.00"),
    ], [delivery("refill", "2024-01-02T06:00:00Z", 100, "4.00")]);

    assert.deepEqual(actual, [{ date: "2024-01-03", gallonsUsed: 20, cost: 60, pricePerGallon: 3 }]);
  });

  // 100 gal, +100 delivered, ends at 90: 110 gallons were used (it used to report the net drop:
  // 10 gal, $30).
  test("a delivery between two readings is added to the gallons used", () => {
    assert.deepEqual(costCalculator!.calculateDailyConsumption([
      reading("initial", "2024-01-01T12:00:00Z", 100, "2.00"),
      reading("latest", "2024-01-03T12:00:00Z", 90, "8.00"),
    ], [delivery("between", "2024-01-02T12:00:00Z", 100, "4.00")]), [
      { date: "2024-01-03", gallonsUsed: 110, cost: 330, pricePerGallon: 3 },
    ]);
  });

  // Codex review: a refill the readings DID see must not also be added as usage.
  test("a refill seen as a rise is not counted as usage, even if its record predates the reading", () => {
    assert.deepEqual(costCalculator!.calculateDailyConsumption([
      reading("measured-before-delivery", "2024-01-01T12:00:00Z", 100, "2.00"),
      reading("scraped-after-delivery", "2024-01-02T12:00:00Z", 100, "2.00"),
      reading("shows-refill", "2024-01-03T12:00:00Z", 200, "3.00"),
    ], [delivery("between", "2024-01-02T06:00:00Z", 100, "4.00")]), []);
  });

  test("a date-only delivery (midnight UTC) seen as a later rise adds no phantom usage", () => {
    assert.deepEqual(costCalculator!.calculateDailyConsumption([
      reading("evening-before", "2024-01-01T21:00:00Z", 100, "2.00"),
      reading("morning-pre-refill", "2024-01-02T09:00:00Z", 100, "2.00"),
      reading("after-afternoon-refill", "2024-01-02T21:00:00Z", 200, "3.00"),
    ], [delivery("date-only", "2024-01-02T00:00:00Z", 100, "4.00")]), []);
  });

  // Codex review round 2.
  test("a weekly cadence with a partial rise places the delivery where the level rose", () => {
    // 100 -> 100 (before the Jan 2 delivery) -> 140 a week later: 100 + 100 - 140 = 60 used, all after the refill.
    assert.deepEqual(costCalculator!.calculateDailyConsumption([
      reading("jan1-evening", "2024-01-01T21:00:00Z", 100, "2.00"),
      reading("jan2-morning", "2024-01-02T09:00:00Z", 100, "2.00"),
      reading("jan9", "2024-01-09T09:00:00Z", 140, "3.00"),
    ], [delivery("date-only", "2024-01-02T00:00:00Z", 100, "4.00")]).map((d) => [d.date, d.gallonsUsed]), [
      ["2024-01-09", 60],
    ]);
  });

  test("a date range that ends before the refill shows up adds no phantom usage", () => {
    // Only the readings up to Jan 2 morning are passed (an endDate filter), but every delivery is.
    assert.deepEqual(costCalculator!.calculateDailyConsumption([
      reading("jan1-evening", "2024-01-01T21:00:00Z", 100, "2.00"),
      reading("jan2-morning", "2024-01-02T09:00:00Z", 100, "2.00"),
    ], [delivery("date-only", "2024-01-02T00:00:00Z", 100, "4.00")]), []);
  });

  test("missing market prices cost zero without discarding consumed gallons", () => {
    assert.deepEqual(costCalculator!.calculateDailyConsumption([
      reading("initial", "2024-01-01T12:00:00Z", 100, null),
      reading("latest", "2024-01-02T12:00:00Z", 95, "4.00"),
    ], []), [{ date: "2024-01-02", gallonsUsed: 5, cost: 0, pricePerGallon: 0 }]);
  });

  test("retains fractional gallons and costs without premature cents rounding", () => {
    const [actual] = costCalculator!.calculateDailyConsumption([
      reading("initial", "2024-01-01T12:00:00Z", "10.50", "2.49"),
      reading("latest", "2024-01-02T12:00:00Z", "9.25"),
    ], []);
    assert.equal(actual.gallonsUsed, 1.25);
    assert.equal(actual.pricePerGallon, 2.49);
    assertClose(actual.cost, 3.1125);
  });

  test("puts a multi-day drop on its ending date and zero-fills intervening dates", (t) => {
    useUTC(t);
    const readings = [
      reading("last", "2024-01-04T12:00:00Z", 91),
      reading("first", "2024-01-01T12:00:00Z", 100),
    ];
    const drop = { date: "2024-01-04", gallonsUsed: 9, cost: 22.5, pricePerGallon: 2.5 };
    assert.deepEqual(costCalculator!.calculateDailyConsumption(readings, []), [drop]);
    assert.deepEqual(costCalculator!.calculateDailyConsumptionFilled(readings, []), [
      { date: "2024-01-01", gallonsUsed: 0, cost: 0, pricePerGallon: 0 },
      { date: "2024-01-02", gallonsUsed: 0, cost: 0, pricePerGallon: 0 },
      { date: "2024-01-03", gallonsUsed: 0, cost: 0, pricePerGallon: 0 },
      drop,
    ]);
  });

  test("zero-fills a flat/refill-only timeline across a year boundary", (t) => {
    useUTC(t);
    const actual = costCalculator!.calculateDailyConsumptionFilled([
      reading("first", "2023-12-31T12:00:00Z", 100),
      reading("last", "2024-01-02T12:00:00Z", 200),
    ], []);
    assert.deepEqual(actual, ["2023-12-31", "2024-01-01", "2024-01-02"].map(date => ({
      date, gallonsUsed: 0, cost: 0, pricePerGallon: 0,
    })));
  });

  test("effectivePercent supports relative fill, absolute gauge, and missing-max fallback", () => {
    assert.equal(costCalculator!.effectivePercent(100, 40, "relative", 200), 50);
    assert.equal(costCalculator!.effectivePercent(100, 40, "absolute", 200), 40);
    for (const max of [undefined, 0, -10]) {
      assert.equal(costCalculator!.effectivePercent(100, 40, "relative", max), 40);
    }
    assert.equal(costCalculator!.effectivePercent(0, 0, "relative", 200), 0);
  });

  test("refill estimate returns null without readings", () => {
    assert.equal(costCalculator!.calculateRefillEstimate([], [], { now: new Date("2024-01-11T12:00:00Z") }), null);
  });

  test("refill estimate needs measurable consumption above the threshold", () => {
    const only = reading("only", "2024-01-11T12:00:00Z", 100);
    for (const readings of [[only], [reading("earlier", "2024-01-01T12:00:00Z", 100), only]]) {
      const actual = costCalculator!.calculateRefillEstimate(readings, [], {
        maxGallons: 200, now: new Date("2024-01-11T12:00:00Z"),
      })!;
      assert.equal(actual.status, "insufficient_data");
      assert.equal(actual.currentPercent, 50);
      assert.equal(actual.refillThresholdGallons, 60);
      assert.equal(actual.dailyRate, 0);
      assert.equal(actual.daysUntilRefill, null);
      assert.equal(actual.refillByDate, null);
      assert.equal(actual.confidence, "low");
    }
  });

  test("refill threshold equality and below-threshold levels request a refill now", () => {
    for (const gallons of [60, 40, 0]) {
      const actual = costCalculator!.calculateRefillEstimate([
        reading("only", "2024-01-11T12:00:00Z", gallons),
      ], [], { maxGallons: 200, now: new Date("2024-01-12T12:00:00Z") })!;
      assert.equal(actual.status, "refill_now");
      assert.equal(actual.daysUntilRefill, 0);
      assert.equal(actual.daysUntilRefillSoonest, 0);
      assert.equal(actual.daysUntilRefillLatest, 0);
      assert.equal(actual.refillByDate, "2024-01-12");
      assert.equal(actual.refillBySoonest, "2024-01-12");
      assert.equal(actual.refillByLatest, "2024-01-12");
      assert.equal(actual.confidence, "high");
    }
  });

  test("refill rates use the actual reading span and the latest reading, even unsorted", () => {
    const actual = costCalculator!.calculateRefillEstimate([
      reading("latest", "2024-01-11T12:00:00Z", 80),
      reading("first", "2024-01-01T12:00:00Z", 100),
    ], [], { now: new Date("2024-01-11T12:00:00Z") })!;
    assert.equal(actual.status, "ok");
    assert.equal(actual.currentGallons, 80);
    assert.equal(actual.currentPercent, 80);
    assert.equal(actual.refillThresholdGallons, 30);
    assert.equal(actual.gallonsUntilRefill, 50);
    assert.equal(actual.dailyRate, 2);
    assert.equal(actual.lifetimeDailyRate, 2);
    assert.equal(actual.recentDailyRate, 2);
    assert.equal(actual.daysUntilRefill, 25);
    assert.equal(actual.daysUntilRefillSoonest, 25);
    assert.equal(actual.daysUntilRefillLatest, 25);
    assert.equal(actual.refillByDate, "2024-02-05");
    assert.equal(actual.confidence, "medium");
  });

  test("refill estimates map an absolute gauge threshold to gallons", () => {
    const actual = costCalculator!.calculateRefillEstimate([
      reading("first", "2024-01-01T12:00:00Z", 200, "2.50", "80"),
      reading("latest", "2024-01-11T12:00:00Z", 100, "2.50", "40"),
    ], [], { percentBasis: "absolute", refillThresholdPercent: 20, now: new Date("2024-01-11T12:00:00Z") })!;
    assert.equal(actual.percentBasis, "absolute");
    assert.equal(actual.currentPercent, 40);
    assert.equal(actual.refillThresholdGallons, 50);
    assert.equal(actual.gallonsUntilRefill, 50);
    assert.equal(actual.daysUntilRefill, 5);
    assert.equal(actual.refillByDate, "2024-01-16");
  });

  test("refill estimates include the 21-day boundary, blend seasonal rates and bound dates", () => {
    const actual = costCalculator!.calculateRefillEstimate([
      reading("old", "2023-12-01T12:00:00Z", 500),
      reading("boundary", "2024-01-01T12:00:00Z", 400),
      reading("latest", "2024-01-22T12:00:00Z", 316),
    ], [], { now: new Date("2024-01-22T12:00:00Z") })!;
    assertClose(actual.lifetimeDailyRate, 184 / 52);
    assert.equal(actual.recentDailyRate, 4);
    assertClose(actual.dailyRate, 254 / 65);
    assert.equal(actual.recentWindowDays, 21);
    assert.equal(actual.daysUntilRefillSoonest, 41);
    assert.equal(actual.daysUntilRefill, 42);
    assert.equal(actual.daysUntilRefillLatest, 46);
    // Counts are floored; projected dates round fractional days to the nearest day.
    assert.equal(actual.refillBySoonest, "2024-03-04");
    assert.equal(actual.refillByDate, "2024-03-04");
    assert.equal(actual.refillByLatest, "2024-03-09");
    assert.equal(actual.confidence, "high");
  });

  test("refill estimates fall back to lifetime usage when recent readings are absent", () => {
    const actual = costCalculator!.calculateRefillEstimate([
      reading("first", "2024-01-01T12:00:00Z", 100),
      reading("latest", "2024-01-11T12:00:00Z", 80),
    ], [], { now: new Date("2024-06-01T12:00:00Z") })!;
    assert.equal(actual.recentDailyRate, 2);
    assert.equal(actual.dailyRate, 2);
    assert.equal(actual.refillByDate, "2024-06-26");
    assert.equal(actual.confidence, "low");
  });
});
