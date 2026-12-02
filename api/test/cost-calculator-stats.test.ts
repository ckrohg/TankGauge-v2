import assert from 'node:assert/strict';
import { after, before, describe } from 'node:test';
import { costCalculator, costTest as test } from './cost-module.ts';
import { delivery, reading } from './fixtures.ts';

// These assertions can run unchanged once the production module is compatible
// with Node's type stripping. The shared import guard explains the current skip.
describe('cost calculator statistics', { concurrency: false }, () => {
  const originalTimeZone = process.env.TZ;

  before(() => {
    process.env.TZ = 'UTC';
  });

  after(() => {
    if (originalTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimeZone;
  });

  for (const readings of [[], [reading('only', '2026-01-15T12:00:00Z', '100')]]) {
    test(`returns empty statistics for ${readings.length} readings`, (t) => {
      t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-02-01T12:00:00Z') });

      assert.deepEqual(costCalculator!.calculateMonthlyStats(readings, []), []);
      assert.deepEqual(costCalculator!.calculateWeeklyConsumption(readings, []), []);
      assert.equal(costCalculator!.calculateConsumptionAnalytics(readings, []), null);
      assert.deepEqual(costCalculator!.calculateLast28DaysStats(readings, []), {
        totalGallons: 0,
        totalCost: 0,
        avgDailyGallons: 0,
        avgDailyCost: 0,
        daysWithData: 0,
      });
    });
  }

  test('monthly statistics zero-fill months across a year boundary and count consumption dates', () => {
    const readings = [
      reading('last', '2026-02-03T12:00:00Z', '86'),
      reading('first', '2025-12-30T12:00:00Z', '100'),
      reading('drop-2', '2026-01-25T12:00:00Z', '86'),
      reading('flat', '2026-01-02T12:00:00Z', '100', '2.50'),
      reading('drop-1', '2026-01-20T12:00:00Z', '90', '4.00'),
    ];

    assert.deepEqual(costCalculator!.calculateMonthlyStats(readings, []), [
      { month: 'December 2025', year: 2025, totalGallons: 0, totalCost: 0, avgDailyUsage: 0, daysInPeriod: 0 },
      { month: 'January 2026', year: 2026, totalGallons: 14, totalCost: 41, avgDailyUsage: 7, daysInPeriod: 2 },
      { month: 'February 2026', year: 2026, totalGallons: 0, totalCost: 0, avgDailyUsage: 0, daysInPeriod: 0 },
    ]);
  });

  test('monthly statistics combine multiple drops on the same date into one usage day', () => {
    const readings = [
      reading('start', '2026-01-01T12:00:00Z', '100'),
      reading('morning', '2026-01-02T09:00:00Z', '98'),
      reading('evening', '2026-01-02T18:00:00Z', '95'),
    ];

    assert.deepEqual(costCalculator!.calculateMonthlyStats(readings, []), [
      { month: 'January 2026', year: 2026, totalGallons: 5, totalCost: 12.5, avgDailyUsage: 5, daysInPeriod: 1 },
    ]);
  });

  test('monthly statistics retain fractional costs without rounding to cents', () => {
    const readings = [
      reading('start', '2026-01-01T12:00:00Z', '100', '2.99'),
      reading('drop-1', '2026-01-02T12:00:00Z', '99.75', '4.01'),
      reading('drop-2', '2026-01-03T12:00:00Z', '99.25'),
    ];
    const [stats] = costCalculator!.calculateMonthlyStats(readings, []);

    assert.equal(stats.totalGallons, 0.75);
    assert.ok(Math.abs(stats.totalCost - 2.7525) < 1e-12);
    assert.equal(stats.avgDailyUsage, 0.375);
    assert.equal(stats.daysInPeriod, 2);
  });

  test('weekly statistics use Sunday boundaries, sort chronologically, and zero-fill intervening weeks', () => {
    const readings = [
      reading('end', '2026-01-18T12:00:00Z', '91'),
      reading('start', '2025-12-27T12:00:00Z', '100', '2.00'),
      reading('drop-2', '2025-12-30T12:00:00Z', '92', '3.00'),
      reading('flat', '2026-01-12T12:00:00Z', '92', '3.00'),
      reading('sunday-drop', '2025-12-28T12:00:00Z', '98', '4.00'),
    ];

    assert.deepEqual(costCalculator!.calculateWeeklyConsumption(readings, []), [
      { weekStart: '2025-12-21', weekEnd: '2025-12-27', gallonsUsed: 0, cost: 0, avgPricePerGallon: 0, daysInWeek: 0 },
      { weekStart: '2025-12-28', weekEnd: '2026-01-03', gallonsUsed: 8, cost: 28, avgPricePerGallon: 3.5, daysInWeek: 2 },
      { weekStart: '2026-01-04', weekEnd: '2026-01-10', gallonsUsed: 0, cost: 0, avgPricePerGallon: 0, daysInWeek: 0 },
      { weekStart: '2026-01-11', weekEnd: '2026-01-17', gallonsUsed: 0, cost: 0, avgPricePerGallon: 0, daysInWeek: 0 },
      { weekStart: '2026-01-18', weekEnd: '2026-01-24', gallonsUsed: 1, cost: 3, avgPricePerGallon: 3, daysInWeek: 1 },
    ]);
  });

  test('weekly prices are weighted by gallons consumed and preserve fractional precision', () => {
    const readings = [
      reading('start', '2026-01-04T12:00:00Z', '100', '2.37'),
      reading('drop-1', '2026-01-05T12:00:00Z', '99', '3.68'),
      reading('drop-2', '2026-01-06T12:00:00Z', '97'),
    ];
    const [week] = costCalculator!.calculateWeeklyConsumption(readings, []);

    assert.equal(week.gallonsUsed, 3);
    assert.ok(Math.abs(week.cost - 9.73) < 1e-12);
    assert.ok(Math.abs(week.avgPricePerGallon - 9.73 / 3) < 1e-12);
    assert.equal(week.daysInWeek, 2);
  });

  for (const [kind, gallons] of [['flat', '100'], ['refill-only', '150']] as const) {
    test(`${kind} readings produce zero monthly/weekly usage and no analytics`, (t) => {
      t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-15T12:00:00Z') });
      const readings = [
        reading('start', '2026-01-01T12:00:00Z', '100'),
        reading('end', '2026-01-15T12:00:00Z', gallons),
      ];

      assert.deepEqual(costCalculator!.calculateMonthlyStats(readings, []), [
        { month: 'January 2026', year: 2026, totalGallons: 0, totalCost: 0, avgDailyUsage: 0, daysInPeriod: 0 },
      ]);
      const weeks = costCalculator!.calculateWeeklyConsumption(readings, []);
      assert.equal(weeks.length, 3);
      for (const week of weeks) {
        assert.equal(week.gallonsUsed, 0);
        assert.equal(week.cost, 0);
        assert.equal(week.avgPricePerGallon, 0);
        assert.equal(week.daysInWeek, 0);
      }
      assert.equal(costCalculator!.calculateConsumptionAnalytics(readings, []), null);
      assert.deepEqual(costCalculator!.calculateLast28DaysStats(readings, []), {
        totalGallons: 0,
        totalCost: 0,
        avgDailyGallons: 0,
        avgDailyCost: 0,
        daysWithData: 0,
      });
    });
  }

  test('analytics averages use the elapsed calendar span, including gaps and flat readings', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-11T12:00:00Z') });
    const readings = [
      reading('end', '2026-01-11T12:00:00Z', '90'),
      reading('start', '2026-01-01T12:00:00Z', '100'),
      reading('flat', '2026-01-04T12:00:00Z', '100'),
    ];
    const stats = costCalculator!.calculateConsumptionAnalytics(readings, []);

    assert.ok(stats);
    assert.equal(stats.dailyAverage, 1);
    assert.equal(stats.weeklyAverage, 7);
    assert.equal(stats.monthlyAverage, 30);
    assert.equal(stats.estimatedDaysUntilEmpty, 90);
    assert.equal(stats.costSinceLastDelivery, 0);
    assert.equal(stats.avgCostPerDay, 0);
    assert.ok(stats.refillEstimate);
    assert.equal(stats.refillEstimate.lifetimeDailyRate, 1);
    assert.equal(stats.refillEstimate.status, 'ok');
  });

  test('analytics rounds elapsed day counts and clamps short spans to one day', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-04T12:00:00Z') });
    for (const [end, expectedDays] of [
      ['2026-01-01T06:00:00Z', 1],
      ['2026-01-02T11:00:00Z', 1],
      ['2026-01-02T12:00:00Z', 2],
      ['2026-01-03T12:00:00Z', 3],
    ] as const) {
      const stats = costCalculator!.calculateConsumptionAnalytics([
        reading('start', '2026-01-01T00:00:00Z', '100'),
        reading('end', end, '90'),
      ], []);

      assert.ok(stats);
      assert.equal(stats.dailyAverage, 10 / expectedDays, end);
      assert.equal(stats.estimatedDaysUntilEmpty, Math.floor(90 / (10 / expectedDays)), end);
    }
  });

  test('analytics blends delivery prices and divides delivery-period costs by consumption records', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-10T12:00:00Z') });
    const readings = [
      reading('end', '2026-01-10T12:00:00Z', '190'),
      reading('start', '2026-01-01T12:00:00Z', '100'),
      reading('refill', '2026-01-05T12:00:00Z', '200'),
      reading('drop', '2026-01-07T12:00:00Z', '194'),
    ];
    const deliveries = [
      delivery('latest', '2026-01-05T12:00:00Z', '100', '4.00'),
      delivery('first', '2026-01-01T12:00:00Z', '100', '2.00'),
    ];
    const stats = costCalculator!.calculateConsumptionAnalytics(readings, deliveries);

    assert.ok(stats);
    assert.equal(stats.dailyAverage, 10 / 9);
    assert.equal(stats.weeklyAverage, (10 / 9) * 7);
    assert.equal(stats.monthlyAverage, (10 / 9) * 30);
    assert.equal(stats.estimatedDaysUntilEmpty, Math.floor(190 / (10 / 9)));
    assert.equal(stats.costSinceLastDelivery, 30);
    assert.equal(stats.avgCostPerDay, 15);
  });

  test('last-28-day statistics include the exact cutoff and average positive consumption records', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-02-01T12:00:00Z') });
    const readings = [
      reading('end', '2026-01-31T12:00:00Z', '90'),
      reading('excluded', '2026-01-04T11:59:59.999Z', '105'),
      reading('cutoff', '2026-01-04T12:00:00Z', '100', '2.50'),
      reading('drop', '2026-01-08T12:00:00Z', '94', '3.00'),
    ];

    assert.deepEqual(costCalculator!.calculateLast28DaysStats(readings, []), {
      totalGallons: 10,
      totalCost: 27,
      avgDailyGallons: 5,
      avgDailyCost: 13.5,
      daysWithData: 2,
    });
  });

  test('last-28-day statistics return zeros when all readings precede the cutoff', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-02-01T12:00:00Z') });
    const readings = [
      reading('start', '2025-12-01T12:00:00Z', '100'),
      reading('end', '2026-01-04T11:59:59.999Z', '90'),
    ];

    assert.deepEqual(costCalculator!.calculateLast28DaysStats(readings, []), {
      totalGallons: 0,
      totalCost: 0,
      avgDailyGallons: 0,
      avgDailyCost: 0,
      daysWithData: 0,
    });
  });
});
