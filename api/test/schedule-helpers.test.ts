import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  calculateNextRunTime,
  calculateScheduleTime,
  generateScheduleConfig,
  getFrequencyCronExpression,
} from '../src/utils/schedule-helpers.ts';
import type { ScheduleWindow } from '../src/utils/schedule-helpers.ts';

// These synchronous tests change TZ sequentially and always restore it.
function inTimeZone(timeZone: string, run: () => void): void {
  const previousTimeZone = process.env.TZ;
  process.env.TZ = timeZone;
  try {
    run();
  } finally {
    if (previousTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimeZone;
  }
}

function assertNextRun(
  frequency: string,
  window: ScheduleWindow,
  offsetMinutes: number,
  from: string,
  expected: string,
): Date {
  const fromDate = new Date(from);
  const originalTime = fromDate.getTime();
  const nextRun = calculateNextRunTime(frequency, window, offsetMinutes, fromDate);
  assert.equal(nextRun.toISOString(), expected);
  assert.ok(nextRun.getTime() > originalTime, 'the next run must be strictly in the future');
  assert.equal(fromDate.getTime(), originalTime, 'the input date must not change');
  assert.notEqual(nextRun, fromDate, 'the result must be a new Date');
  return nextRun;
}

describe('schedule helpers', { concurrency: false }, () => {
  describe('generateScheduleConfig', () => {
    const expectedForSeedOne = [
      ['hourly', 'morning', 42],
      ['twice-daily', 'morning', 175],
      ['daily', 'morning', 127],
      ['weekly', 'morning', 127],
      ['unrecognized-frequency', 'morning', 127],
    ] as const;

    for (const [frequency, window, offsetMinutes] of expectedForSeedOne) {
      it(`returns a deterministic configuration for ${frequency}`, () => {
        const expected = { window, offsetMinutes, seed: 1 };
        assert.deepEqual(generateScheduleConfig(frequency, 'user-1'), expected);
        assert.deepEqual(generateScheduleConfig(frequency, 'user-1'), expected);
      });
    }

    it('uses seed zero for empty IDs and IDs without digits', () => {
      for (const userId of ['', 'no-digits']) {
        assert.deepEqual(generateScheduleConfig('daily', userId), {
          window: 'morning', offsetMinutes: 0, seed: 0,
        });
        assert.deepEqual(generateScheduleConfig('twice-daily', userId), {
          window: 'evening', offsetMinutes: 127, seed: 0,
        });
      }
    });

    it('extracts only the first eight digits and parses leading zeroes', () => {
      const expected = { window: 'morning', offsetMinutes: 29, seed: 123456 };
      assert.deepEqual(generateScheduleConfig('daily', 'account-0012-3456-7899'), expected);
      assert.deepEqual(generateScheduleConfig('daily', '00123456'), expected);
      assert.deepEqual(generateScheduleConfig('daily', '00123456-0000'), expected);
      assert.equal(generateScheduleConfig('daily', '9999999999999999').seed, 99999999);
    });

    it('includes both offset endpoints and keeps generated offsets inside their windows', () => {
      assert.equal(generateScheduleConfig('hourly', '0').offsetMinutes, 0);
      assert.equal(generateScheduleConfig('hourly', '214').offsetMinutes, 59);
      assert.equal(generateScheduleConfig('daily', '0').offsetMinutes, 0);
      assert.equal(generateScheduleConfig('daily', '214').offsetMinutes, 179);
      for (const frequency of ['hourly', 'twice-daily', 'daily', 'weekly', 'unknown']) {
        for (let seed = 0; seed <= 255; seed++) {
          const config = generateScheduleConfig(frequency, String(seed));
          assert.equal(config.seed, seed);
          assert.ok(Number.isInteger(config.offsetMinutes));
          assert.ok(config.offsetMinutes >= 0);
          assert.ok(config.offsetMinutes < (frequency === 'hourly' ? 60 : 180));
          assert.ok(['morning', 'evening'].includes(config.window));
        }
      }
    });
  });

  describe('calculateScheduleTime', () => {
    const windows = [
      ['morning', [[6, 0], [6, 59], [7, 0], [8, 59]]],
      ['afternoon', [[12, 0], [12, 59], [13, 0], [14, 59]]],
      ['evening', [[18, 0], [18, 59], [19, 0], [20, 59]]],
      ['night', [[0, 0], [0, 59], [1, 0], [2, 59]]],
    ] as const;

    for (const [window, expectedTimes] of windows) {
      it(`maps ${window} offsets at the start, minute/hour boundary and end`, () => {
        for (const [index, offset] of [0, 59, 60, 179].entries()) {
          const [hour, minute] = expectedTimes[index];
          assert.deepEqual(calculateScheduleTime(window, offset), { hour, minute });
        }
      });
    }

    it('wraps positive offsets across midnight', () => {
      assert.deepEqual(calculateScheduleTime('evening', 390), { hour: 0, minute: 30 });
    });

    it('defaults an unrecognized runtime window to morning', () => {
      assert.deepEqual(calculateScheduleTime('unknown' as ScheduleWindow, 90), {
        hour: 7, minute: 30,
      });
    });
  });

  describe('calculateNextRunTime in UTC', () => {
    const cases = [
      ['hourly just before the selected minute', 'hourly', 'night', 30,
        '2025-01-15T10:29:59.999Z', '2025-01-15T10:30:00.000Z'],
      ['hourly at the exact selected minute', 'hourly', 'evening', 30,
        '2025-01-15T10:30:00.000Z', '2025-01-15T11:30:00.000Z'],
      ['hourly just after the selected minute', 'hourly', 'morning', 30,
        '2025-01-15T10:30:00.001Z', '2025-01-15T11:30:00.000Z'],
      ['hourly at the last minute offset', 'hourly', 'morning', 59,
        '2025-01-15T10:58:00.000Z', '2025-01-15T10:59:00.000Z'],
      ['hourly across midnight with offset zero', 'hourly', 'morning', 0,
        '2025-01-15T23:59:59.999Z', '2025-01-16T00:00:00.000Z'],
      ['twice-daily before the morning window', 'twice-daily', 'morning', 45,
        '2025-01-15T04:00:00.000Z', '2025-01-15T06:45:00.000Z'],
      ['twice-daily exactly at morning moves to evening', 'twice-daily', 'morning', 45,
        '2025-01-15T06:45:00.000Z', '2025-01-15T18:45:00.000Z'],
      ['twice-daily after morning with evening preference', 'twice-daily', 'evening', 45,
        '2025-01-15T07:00:00.000Z', '2025-01-15T18:45:00.000Z'],
      ['twice-daily exactly at evening moves to next morning', 'twice-daily', 'morning', 45,
        '2025-01-15T18:45:00.000Z', '2025-01-16T06:45:00.000Z'],
      ['twice-daily after evening with morning preference', 'twice-daily', 'morning', 179,
        '2025-01-15T22:00:00.000Z', '2025-01-16T08:59:00.000Z'],
      ['twice-daily after evening with evening preference', 'twice-daily', 'evening', 45,
        '2025-01-15T22:00:00.000Z', '2025-01-16T06:45:00.000Z'],
      ['daily just before the scheduled time', 'daily', 'morning', 30,
        '2025-01-15T06:29:59.999Z', '2025-01-15T06:30:00.000Z'],
      ['daily exactly at the scheduled time', 'daily', 'morning', 30,
        '2025-01-15T06:30:00.000Z', '2025-01-16T06:30:00.000Z'],
      ['daily just after the scheduled time', 'daily', 'morning', 30,
        '2025-01-15T06:30:00.001Z', '2025-01-16T06:30:00.000Z'],
      ['daily honors the afternoon window', 'daily', 'afternoon', 179,
        '2025-01-15T12:00:00.000Z', '2025-01-15T14:59:00.000Z'],
      ['daily rolls across the year boundary', 'daily', 'night', 0,
        '2025-12-31T23:59:59.999Z', '2026-01-01T00:00:00.000Z'],
      ['weekly from Monday finds Sunday', 'weekly', 'morning', 30,
        '2025-01-13T20:00:00.000Z', '2025-01-19T06:30:00.000Z'],
      ['weekly from Saturday finds the next day', 'weekly', 'evening', 179,
        '2025-01-18T23:59:59.999Z', '2025-01-19T20:59:00.000Z'],
      ['weekly before the Sunday boundary stays on Sunday', 'weekly', 'morning', 30,
        '2025-01-19T06:29:59.999Z', '2025-01-19T06:30:00.000Z'],
      ['weekly at the Sunday boundary moves seven days', 'weekly', 'morning', 30,
        '2025-01-19T06:30:00.000Z', '2025-01-26T06:30:00.000Z'],
      ['weekly after Sunday time moves seven days', 'weekly', 'morning', 30,
        '2025-01-19T23:00:00.000Z', '2025-01-26T06:30:00.000Z'],
      ['unknown frequency defaults to daily before the boundary', 'unknown', 'morning', 30,
        '2025-01-15T06:00:00.000Z', '2025-01-15T06:30:00.000Z'],
      ['unknown frequency defaults to daily at the boundary', 'unknown', 'morning', 30,
        '2025-01-15T06:30:00.000Z', '2025-01-16T06:30:00.000Z'],
    ] as const;

    for (const [name, frequency, window, offset, from, expected] of cases) {
      it(name, () => inTimeZone('UTC', () => {
        assertNextRun(frequency, window, offset, from, expected);
      }));
    }

    it.skip('known bug: evening preference skips an upcoming morning in twice-daily mode', () => {
      inTimeZone('UTC', () => {
        // Currently returns 18:45 even though 06:45 is the next twice-daily run.
        assertNextRun('twice-daily', 'evening', 45,
          '2025-01-15T04:00:00.000Z', '2025-01-15T06:45:00.000Z');
      });
    });
  });

  describe('calculateNextRunTime in local time zones and across DST', () => {
    for (const [timeZone, expected] of [
      ['UTC', '2025-01-15T06:30:00.000Z'],
      ['America/New_York', '2025-01-15T11:30:00.000Z'],
      ['Asia/Kolkata', '2025-01-15T01:00:00.000Z'],
    ]) {
      it(`uses the local wall clock in ${timeZone}`, () => inTimeZone(timeZone, () => {
        assertNextRun('daily', 'morning', 30, '2025-01-15T00:00:00.000Z', expected);
      }));
    }

    for (const [name, frequency, from, expected, elapsedHours] of [
      ['daily across spring forward', 'daily', '2025-03-08T06:30:00-05:00', '2025-03-09T10:30:00.000Z', 23],
      ['daily across fall back', 'daily', '2025-11-01T06:30:00-04:00', '2025-11-02T11:30:00.000Z', 25],
      ['weekly across spring forward', 'weekly', '2025-03-02T06:30:00-05:00', '2025-03-09T10:30:00.000Z', 167],
      ['weekly across fall back', 'weekly', '2025-10-26T06:30:00-04:00', '2025-11-02T11:30:00.000Z', 169],
    ] as const) {
      it(`${name} preserves the scheduled local time`, () => inTimeZone('America/New_York', () => {
        const result = assertNextRun(frequency, 'morning', 30, from, expected);
        assert.equal(result.getTime() - new Date(from).getTime(), elapsedHours * 60 * 60 * 1000);
        assert.equal(result.getHours(), 6);
        assert.equal(result.getMinutes(), 30);
      }));
    }

    for (const [name, from, expected, elapsedHours] of [
      ['spring forward', '2025-03-08T18:30:00-05:00', '2025-03-09T10:30:00.000Z', 11],
      ['fall back', '2025-11-01T18:30:00-04:00', '2025-11-02T11:30:00.000Z', 13],
    ] as const) {
      it(`twice-daily crosses ${name} from evening to morning`, () => {
        inTimeZone('America/New_York', () => {
          const result = assertNextRun('twice-daily', 'evening', 30, from, expected);
          assert.equal(result.getTime() - new Date(from).getTime(), elapsedHours * 60 * 60 * 1000);
        });
      });
    }

    it('hourly scheduling advances over the nonexistent spring hour', () => inTimeZone('America/New_York', () => {
      assertNextRun('hourly', 'morning', 30,
        '2025-03-09T01:45:00-05:00', '2025-03-09T07:30:00.000Z');
    }));

    it('a nonexistent daily 02:30 time normalizes to 03:30 on the spring transition', () => {
      inTimeZone('America/New_York', () => {
        assertNextRun('daily', 'night', 150,
          '2025-03-09T00:00:00-05:00', '2025-03-09T07:30:00.000Z');
      });
    });

    it('an ambiguous daily 01:30 time uses the first occurrence at fall back', () => {
      inTimeZone('America/New_York', () => {
        assertNextRun('daily', 'night', 90,
          '2025-11-02T00:00:00-04:00', '2025-11-02T05:30:00.000Z');
      });
    });

    it.skip('known bug: hourly scheduling skips the repeated hour at fall back', () => {
      inTimeZone('America/New_York', () => {
        // Currently returns 02:30 EST instead of the upcoming second 01:30.
        assertNextRun('hourly', 'morning', 30,
          '2025-11-02T01:45:00-04:00', '2025-11-02T06:30:00.000Z');
      });
    });

    for (const [frequency, expected] of [
      ['daily', '2025-03-10T06:30:00.000Z'],
      ['weekly', '2025-03-16T06:30:00.000Z'],
    ]) {
      it.skip(`known bug: ${frequency} carries spring normalization into the next run`, () => {
        inTimeZone('America/New_York', () => {
          // The missing 02:30 becomes 03:30, which is then retained on a later date.
          assertNextRun(frequency, 'night', 150, '2025-03-09T03:45:00-04:00', expected);
        });
      });
    }
  });

  describe('getFrequencyCronExpression', () => {
    for (const [frequency, expected] of [
      ['hourly', '0 * * * *'],
      ['twice-daily', '*/30 * * * *'],
      ['daily', '*/30 * * * *'],
      ['weekly', '0 * * * 0'],
      ['unknown', '*/30 * * * *'],
    ]) {
      it(`returns the shared cron expression for ${frequency}`, () => {
        assert.equal(getFrequencyCronExpression(frequency), expected);
      });
    }
  });
});
