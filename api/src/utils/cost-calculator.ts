import { type TankReading, type Delivery } from "../schema.js";

export interface DailyConsumption {
  date: string;
  gallonsUsed: number;
  cost: number;
  pricePerGallon: number;
}

export interface TankInventory {
  deliveryId: string;
  gallonsRemaining: number;
  pricePerGallon: number;
}

export interface MonthlyStats {
  month: string;
  year: number;
  totalGallons: number;
  totalCost: number;
  avgDailyUsage: number;
  daysInPeriod: number;
}

// How a threshold percentage is interpreted:
//  - 'relative'  → % of the historical max fill (current ÷ all-time max gallons).
//                  Intuitive ("50% of a full tank"); the default.
//  - 'absolute'  → the raw tankfarm gauge %, where a full propane tank reads ~80%.
export type PercentBasis = "relative" | "absolute";

export interface RefillOptions {
  refillThresholdPercent?: number;
  percentBasis?: PercentBasis;
  maxGallons?: number; // all-time max remainingGallons; used for the 'relative' basis
}

export interface RefillEstimate {
  // 'ok' = future date estimated; 'refill_now' = already at/below threshold;
  // 'insufficient_data' = no measurable usage to extrapolate from.
  status: "ok" | "refill_now" | "insufficient_data";
  percentBasis: PercentBasis;
  currentGallons: number;
  currentPercent: number; // in the chosen basis
  refillThresholdPercent: number;
  refillThresholdGallons: number;
  gallonsUntilRefill: number;
  // gal/day rates used to build the estimate
  dailyRate: number; // blended point estimate
  recentDailyRate: number; // trailing-window rate (responsive to current season)
  lifetimeDailyRate: number; // full-history rate (stable)
  recentWindowDays: number;
  // Point estimate + a soonest/latest band from the spread of the rates above
  daysUntilRefill: number | null;
  daysUntilRefillSoonest: number | null;
  daysUntilRefillLatest: number | null;
  refillByDate: string | null; // yyyy-mm-dd, point estimate
  refillBySoonest: string | null;
  refillByLatest: string | null;
  confidence: "high" | "medium" | "low";
}

export interface ConsumptionAnalytics {
  dailyAverage: number;
  weeklyAverage: number;
  monthlyAverage: number;
  estimatedDaysUntilEmpty: number;
  costSinceLastDelivery: number;
  avgCostPerDay: number;
  refillEstimate: RefillEstimate | null;
}

export interface Last28DaysStats {
  totalGallons: number;
  totalCost: number;
  avgDailyGallons: number;
  avgDailyCost: number;
  daysWithData: number;
}

export interface WeeklyConsumption {
  weekStart: string;
  weekEnd: string;
  gallonsUsed: number;
  cost: number;
  avgPricePerGallon: number;
  daysInWeek: number;
}

/**
 * Calculate the cost and weighted average price of consumed fuel using Weighted Average Cost.
 * 
 * WAC Approach: The tank is treated as a blended pool. When a delivery is added at a different
 * price, it blends with existing fuel to calculate a new average. Consumption is priced at this
 * blended rate until the next delivery changes the mix.
 * 
 * This implementation:
 * 1. Builds tank state by processing deliveries and readings chronologically
 * 2. Reconciles modeled inventory to actual readings at each checkpoint
 * 3. Uses market price (pricePerGallon from readings) when no delivery history exists
 * 4. For mid-interval deliveries, uses the post-delivery blended price (simplified approach)
 * 
 * @param gallonsConsumed - Amount of fuel consumed in this period
 * @param deliveries - All deliveries
 * @param readings - All readings to track inventory
 * @param currentReading - The reading where consumption occurred  
 * @param previousReading - The reading before consumption
 * @returns Object with totalCost and avgPricePerGallon for the consumed fuel
 */
function calculateConsumptionCost(
  gallonsConsumed: number,
  deliveries: Delivery[],
  readings: TankReading[],
  currentReading: TankReading,
  previousReading: TankReading
): { totalCost: number; avgPricePerGallon: number } {
  if (gallonsConsumed <= 0) {
    return { totalCost: 0, avgPricePerGallon: 0 };
  }

  // Sort deliveries and readings by date
  const sortedDeliveries = [...deliveries]
    .filter(d => new Date(d.deliveryDate) <= new Date(currentReading.scrapedAt))
    .sort((a, b) => new Date(a.deliveryDate).getTime() - new Date(b.deliveryDate).getTime());

  const sortedReadings = [...readings].sort(
    (a, b) => new Date(a.scrapedAt).getTime() - new Date(b.scrapedAt).getTime()
  );

  // If no deliveries, use market price from reading as fallback
  if (sortedDeliveries.length === 0) {
    const marketPrice = parseFloat(previousReading.pricePerGallon || '0');
    return {
      totalCost: gallonsConsumed * marketPrice,
      avgPricePerGallon: marketPrice,
    };
  }

  // Track tank state: value and gallons
  let tankValue = 0;
  let tankGallons = 0;
  let weightedAvgPrice = 0;
  let deliveryIdx = 0;
  let prevReadingGallons = 0;

  // Process all readings up to and including previous reading
  for (let i = 0; i < sortedReadings.length; i++) {
    const reading = sortedReadings[i];
    const readingDate = new Date(reading.scrapedAt);
    const readingGallons = parseFloat(reading.remainingGallons);
    const marketPrice = parseFloat(reading.pricePerGallon || '0');
    
    // Add any deliveries that occurred up to this reading
    while (deliveryIdx < sortedDeliveries.length && 
           new Date(sortedDeliveries[deliveryIdx].deliveryDate) <= readingDate) {
      const d = sortedDeliveries[deliveryIdx];
      const dGallons = parseFloat(d.amountGallons);
      const dPrice = parseFloat(d.pricePerGallon);
      
      // Blend: new_avg = (old_value + delivery_value) / (old_gallons + delivery_gallons)
      tankValue += dGallons * dPrice;
      tankGallons += dGallons;
      weightedAvgPrice = tankGallons > 0 ? tankValue / tankGallons : 0;
      
      deliveryIdx++;
    }

    // Apply consumption between readings (if consumption detected)
    if (i > 0 && prevReadingGallons > readingGallons) {
      const consumed = prevReadingGallons - readingGallons;
      // Under WAC, consumption doesn't change the average price, just reduces inventory
      const consumedValue = consumed * weightedAvgPrice;
      tankValue = Math.max(0, tankValue - consumedValue);
      tankGallons = Math.max(0, tankGallons - consumed);
    }

    // Reconcile: Align modeled inventory to actual reading
    // This corrects for sensor drift, data gaps, and mid-season starts
    if (readingGallons > 0) {
      if (weightedAvgPrice === 0) {
        // No price yet - seed from market price
        weightedAvgPrice = marketPrice;
      }
      if (tankGallons !== readingGallons) {
        // Adjust to match reading, preserving weighted average price
        tankGallons = readingGallons;
        tankValue = readingGallons * weightedAvgPrice;
      }
    }
    
    prevReadingGallons = readingGallons;
    
    // Stop after processing previous reading
    if (reading.id === previousReading.id) break;
  }

  // Process any deliveries between previous and current reading
  // (Blend them before pricing the consumption)
  const currReadingDate = new Date(currentReading.scrapedAt);
  while (deliveryIdx < sortedDeliveries.length && 
         new Date(sortedDeliveries[deliveryIdx].deliveryDate) <= currReadingDate) {
    const d = sortedDeliveries[deliveryIdx];
    const dGallons = parseFloat(d.amountGallons);
    const dPrice = parseFloat(d.pricePerGallon);
    
    tankValue += dGallons * dPrice;
    tankGallons += dGallons;
    weightedAvgPrice = tankGallons > 0 ? tankValue / tankGallons : weightedAvgPrice;
    
    deliveryIdx++;
  }

  // Final fallback: ensure we have a price
  if (weightedAvgPrice === 0) {
    weightedAvgPrice = parseFloat(previousReading.pricePerGallon || '0');
  }

  // Price consumption at current weighted average
  const totalCost = gallonsConsumed * weightedAvgPrice;

  return {
    totalCost,
    avgPricePerGallon: weightedAvgPrice,
  };
}

/**
 * Calculate daily consumption between consecutive readings using Weighted Average Cost.
 * This accounts for the tank containing a blended mix of fuel from multiple deliveries at different prices.
 * When a delivery is added, the price is blended with existing tank contents to calculate a new weighted average.
 * All consumption is priced at this blended rate until the next delivery changes the mix.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
/** When the gauge actually measured: Tankfarm's own timestamp when known, else when we scraped it. */
const measuredAt = (r: TankReading): number => new Date(r.tankfarmLastUpdate ?? r.scrapedAt).getTime();

/**
 * Delivered gallons to add to each interval i (sortedReadings[i-1] -> sortedReadings[i]).
 *
 * The net drop between two readings misses a delivery made between them (100 gal, +100 delivered,
 * then 90 gal is 110 gallons used, not 10). But delivery times are imprecise (some records are
 * date-only, midnight UTC) and readings are measured hours before they are scraped, so a delivery is
 * placed by where the readings show it, starting from the first reading at or after it:
 *  1. if that interval rose (by at least 10% of the delivery), the delivery is there;
 *  2. else if the next interval rose and the delivery may really have been later than recorded
 *     (that first reading came within two days of it), it is there;
 *  3. else, if a later reading exists, the readings never saw it: it is in the first interval;
 *  4. else (that interval is the last one visible, so a rise could still come in readings not
 *     passed in) it is counted only if its time is exact and that reading came 12 h or more after it.
 * An interval holding a seen refill nets to ~0 and is skipped by the caller, as before.
 */
function deliveredGallonsByInterval(sortedReadings: TankReading[], deliveries: Delivery[]): Map<number, number> {
  const out = new Map<number, number>();
  const gallonsAt = (i: number) => parseFloat(sortedReadings[i].remainingGallons);
  for (const d of deliveries) {
    const date = new Date(d.deliveryDate);
    const at = date.getTime();
    const gallons = parseFloat(d.amountGallons);
    if (!(gallons > 0)) continue;
    const dateOnly = date.getUTCHours() === 0 && date.getUTCMinutes() === 0 && date.getUTCSeconds() === 0 && date.getUTCMilliseconds() === 0;
    let k = -1;
    for (let i = 1; i < sortedReadings.length; i++) {
      if (measuredAt(sortedReadings[i]) >= at && measuredAt(sortedReadings[i - 1]) < at) { k = i; break; }
    }
    if (k < 0) continue; // before the first reading or after the last: nothing to place it in
    const rose = (i: number) => i < sortedReadings.length && gallonsAt(i) - gallonsAt(i - 1) >= gallons * 0.1;
    let into: number | null;
    if (rose(k)) into = k;
    else if (rose(k + 1) && measuredAt(sortedReadings[k]) - at < 2 * DAY_MS) into = k + 1;
    else if (k + 1 < sortedReadings.length) into = k;
    else into = !dateOnly && measuredAt(sortedReadings[k]) - at >= DAY_MS / 2 ? k : null;
    if (into !== null) out.set(into, (out.get(into) ?? 0) + gallons);
  }
  return out;
}

export function calculateDailyConsumption(
  readings: TankReading[],
  deliveries: Delivery[]
): DailyConsumption[] {
  if (readings.length < 2) return [];

  const sortedReadings = [...readings].sort(
    (a, b) => new Date(a.scrapedAt).getTime() - new Date(b.scrapedAt).getTime()
  );

  const dailyData: DailyConsumption[] = [];
  const deliveredByInterval = deliveredGallonsByInterval(sortedReadings, deliveries);

  for (let i = 1; i < sortedReadings.length; i++) {
    const current = sortedReadings[i];
    const previous = sortedReadings[i - 1];

    // Gallons delivered in this interval were in the tank too (see deliveredGallonsByInterval).
    const gallonsUsed =
      parseFloat(previous.remainingGallons) +
      (deliveredByInterval.get(i) ?? 0) -
      parseFloat(current.remainingGallons);

    // Only include if consumption is positive
    if (gallonsUsed > 0) {
      // Calculate cost of actual fuel consumed using FIFO
      const { totalCost, avgPricePerGallon } = calculateConsumptionCost(
        gallonsUsed,
        deliveries,
        readings,
        current,
        previous
      );

      dailyData.push({
        date: new Date(current.scrapedAt).toISOString().split('T')[0],
        gallonsUsed,
        cost: totalCost,
        pricePerGallon: avgPricePerGallon,
      });
    }
  }

  return dailyData;
}

/**
 * Calculate daily consumption with zero-fill for days with no consumption.
 * Returns a continuous timeline so charts don't have gaps.
 */
export function calculateDailyConsumptionFilled(
  readings: TankReading[],
  deliveries: Delivery[]
): DailyConsumption[] {
  if (readings.length < 2) return [];

  const dailyData = calculateDailyConsumption(readings, deliveries);

  // Build a set of days that have consumption data
  const consumptionByDate = new Map<string, DailyConsumption>();
  dailyData.forEach(d => consumptionByDate.set(d.date, d));

  // Determine the full date range from readings
  const sortedReadings = [...readings].sort(
    (a, b) => new Date(a.scrapedAt).getTime() - new Date(b.scrapedAt).getTime()
  );
  const firstDate = new Date(sortedReadings[0].scrapedAt);
  const lastDate = new Date(sortedReadings[sortedReadings.length - 1].scrapedAt);

  // Fill in all days in the range
  const filled: DailyConsumption[] = [];
  const cursor = new Date(firstDate);
  cursor.setHours(0, 0, 0, 0);

  while (cursor <= lastDate) {
    const dateKey = cursor.toISOString().split('T')[0];
    const existing = consumptionByDate.get(dateKey);
    filled.push(existing || {
      date: dateKey,
      gallonsUsed: 0,
      cost: 0,
      pricePerGallon: 0,
    });
    cursor.setDate(cursor.getDate() + 1);
  }

  return filled;
}

/**
 * Calculate monthly statistics
 */
export function calculateMonthlyStats(
  readings: TankReading[],
  deliveries: Delivery[]
): MonthlyStats[] {
  if (readings.length < 2) return [];

  const dailyData = calculateDailyConsumption(readings, deliveries);

  // Determine the full date range from readings
  const sortedReadings = [...readings].sort(
    (a, b) => new Date(a.scrapedAt).getTime() - new Date(b.scrapedAt).getTime()
  );
  const firstDate = new Date(sortedReadings[0].scrapedAt);
  const lastDate = new Date(sortedReadings[sortedReadings.length - 1].scrapedAt);

  const monthlyMap = new Map<string, { gallons: number; cost: number; days: Set<string> }>();

  // Create entries for ALL months in the readings range
  const monthCursor = new Date(firstDate.getFullYear(), firstDate.getMonth(), 1);
  while (monthCursor <= lastDate) {
    const monthKey = `${monthCursor.getFullYear()}-${String(monthCursor.getMonth() + 1).padStart(2, '0')}`;
    monthlyMap.set(monthKey, { gallons: 0, cost: 0, days: new Set() });
    monthCursor.setMonth(monthCursor.getMonth() + 1);
  }

  // Fill in actual consumption data
  dailyData.forEach((day) => {
    const date = new Date(day.date);
    const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

    const stats = monthlyMap.get(monthKey);
    if (stats) {
      stats.gallons += day.gallonsUsed;
      stats.cost += day.cost;
      stats.days.add(day.date);
    }
  });

  const monthlyStats: MonthlyStats[] = [];
  monthlyMap.forEach((stats, monthKey) => {
    const [year, month] = monthKey.split('-');
    const daysInPeriod = stats.days.size;

    monthlyStats.push({
      month: new Date(parseInt(year), parseInt(month) - 1).toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
      }),
      year: parseInt(year),
      totalGallons: stats.gallons,
      totalCost: stats.cost,
      avgDailyUsage: daysInPeriod > 0 ? stats.gallons / daysInPeriod : 0,
      daysInPeriod,
    });
  });

  // Sort ascending (oldest first) so charts display time left-to-right
  return monthlyStats.sort((a, b) => {
    if (a.year !== b.year) return a.year - b.year;
    return new Date(a.month).getMonth() - new Date(b.month).getMonth();
  });
}

// Trailing window used to capture the *current* season's burn rate.
const REFILL_RECENT_WINDOW_DAYS = 21;

function toDateOnly(d: Date): string {
  return d.toISOString().split("T")[0];
}

function addDaysToDate(base: Date, days: number): Date {
  return new Date(base.getTime() + Math.round(days) * 24 * 60 * 60 * 1000);
}

// Average daily gallons consumed over a set of readings, measured against the
// actual calendar span (not just days with a detected drop) so that flat/low-usage
// days are not excluded — same convention as calculateConsumptionAnalytics.
function dailyUsageRate(readings: TankReading[], deliveries: Delivery[]): number {
  if (readings.length < 2) return 0;
  const daily = calculateDailyConsumption(readings, deliveries);
  const totalGallons = daily.reduce((sum, d) => sum + d.gallonsUsed, 0);
  const sorted = [...readings].sort(
    (a, b) => new Date(a.scrapedAt).getTime() - new Date(b.scrapedAt).getTime()
  );
  const spanDays = Math.max(
    1,
    Math.round(
      (new Date(sorted[sorted.length - 1].scrapedAt).getTime() -
        new Date(sorted[0].scrapedAt).getTime()) /
        (1000 * 60 * 60 * 24)
    )
  );
  return totalGallons / spanDays;
}

/**
 * Convert a reading into a percentage in the requested basis.
 *  - 'relative' → current gallons as a share of the historical max fill.
 *  - 'absolute' → the raw tankfarm gauge percentage.
 * Falls back to the gauge % if a relative basis is requested without a max.
 */
export function effectivePercent(
  currentGallons: number,
  gaugePercent: number,
  basis: PercentBasis,
  maxGallons?: number
): number {
  if (basis === "relative" && maxGallons && maxGallons > 0) {
    return (currentGallons / maxGallons) * 100;
  }
  return gaugePercent;
}

/**
 * Estimate when the tank will reach the refill threshold (default 30%).
 *
 * Upgrades over the old `estimatedDaysUntilEmpty`:
 *  - Targets a *refill* threshold (you reorder before empty), not 0 gallons.
 *  - Threshold is interpreted in the chosen basis (relative to max fill by
 *    default, or the absolute gauge %).
 *  - Blends a recent trailing-window rate (responsive to the current season —
 *    propane burn swings hard between winter heating and summer) with the stable
 *    full-history rate, so a cold snap doesn't take weeks to show up.
 *  - Returns a soonest/latest band and a confidence level instead of one hard date.
 *
 * Shared by the dashboard card and the weekly email so they never disagree.
 */
export function calculateRefillEstimate(
  readings: TankReading[],
  deliveries: Delivery[],
  opts: RefillOptions & { now?: Date } = {}
): RefillEstimate | null {
  if (readings.length === 0) return null;

  const refillThresholdPercent = opts.refillThresholdPercent ?? 30;
  const percentBasis: PercentBasis = opts.percentBasis ?? "relative";
  const now = opts.now ?? new Date();

  const sorted = [...readings].sort(
    (a, b) => new Date(a.scrapedAt).getTime() - new Date(b.scrapedAt).getTime()
  );
  const latest = sorted[sorted.length - 1];
  const currentGallons = parseFloat(latest.remainingGallons);
  const gaugePercent = parseFloat(latest.levelPercentage);

  // All-time max fill — prefer the value passed in (queried across all readings),
  // else derive it from whatever readings we have.
  const maxGallons =
    opts.maxGallons && opts.maxGallons > 0
      ? opts.maxGallons
      : Math.max(...sorted.map((r) => parseFloat(r.remainingGallons)));

  const currentPercent = effectivePercent(currentGallons, gaugePercent, percentBasis, maxGallons);

  // Map the percentage threshold to gallons in the chosen basis.
  let refillThresholdGallons: number;
  if (percentBasis === "relative" && maxGallons > 0) {
    refillThresholdGallons = maxGallons * (refillThresholdPercent / 100);
  } else {
    // Absolute: gallons-per-gauge-percent × threshold, robust to capacity defs.
    const gallonsPerPercent = gaugePercent > 0 ? currentGallons / gaugePercent : 0;
    refillThresholdGallons = gallonsPerPercent * refillThresholdPercent;
  }
  const gallonsUntilRefill = currentGallons - refillThresholdGallons;

  const lifetimeDailyRate = dailyUsageRate(sorted, deliveries);

  const windowStart = new Date(now.getTime() - REFILL_RECENT_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const recentReadings = sorted.filter((r) => new Date(r.scrapedAt) >= windowStart);
  const recentDailyRate =
    recentReadings.length >= 2 ? dailyUsageRate(recentReadings, deliveries) : lifetimeDailyRate;

  const recentSpanDays =
    recentReadings.length >= 2
      ? Math.max(
          1,
          (new Date(recentReadings[recentReadings.length - 1].scrapedAt).getTime() -
            new Date(recentReadings[0].scrapedAt).getTime()) /
            (1000 * 60 * 60 * 24)
        )
      : 0;

  // Weight recent usage by how much of the window it actually covers, capped at
  // 80% so the lifetime rate always anchors the estimate.
  const recentWeight = Math.min(1, recentSpanDays / REFILL_RECENT_WINDOW_DAYS) * 0.8;
  const blendedRate = recentWeight * recentDailyRate + (1 - recentWeight) * lifetimeDailyRate;

  const base: RefillEstimate = {
    status: "ok",
    percentBasis,
    currentGallons,
    currentPercent,
    refillThresholdPercent,
    refillThresholdGallons,
    gallonsUntilRefill,
    dailyRate: blendedRate,
    recentDailyRate,
    lifetimeDailyRate,
    recentWindowDays: REFILL_RECENT_WINDOW_DAYS,
    daysUntilRefill: null,
    daysUntilRefillSoonest: null,
    daysUntilRefillLatest: null,
    refillByDate: null,
    refillBySoonest: null,
    refillByLatest: null,
    confidence: "low",
  };

  // Already at/below the refill threshold (compared in the chosen basis).
  if (currentPercent <= refillThresholdPercent || gallonsUntilRefill <= 0) {
    return {
      ...base,
      status: "refill_now",
      daysUntilRefill: 0,
      daysUntilRefillSoonest: 0,
      daysUntilRefillLatest: 0,
      refillByDate: toDateOnly(now),
      refillBySoonest: toDateOnly(now),
      refillByLatest: toDateOnly(now),
      confidence: "high",
    };
  }

  // No measurable usage to extrapolate from (e.g. brand-new tank, or a long flat
  // stretch below gauge resolution).
  if (blendedRate <= 0) {
    return { ...base, status: "insufficient_data" };
  }

  const daysPoint = gallonsUntilRefill / blendedRate;
  const candidateRates = [recentDailyRate, lifetimeDailyRate, blendedRate].filter((r) => r > 0);
  const rateFast = Math.max(...candidateRates); // faster burn -> sooner
  const rateSlow = Math.min(...candidateRates); // slower burn -> later
  const daysSoonest = gallonsUntilRefill / rateFast;
  const daysLatest = gallonsUntilRefill / rateSlow;

  // Confidence from how much recent data we have and how much the recent rate
  // disagrees with the lifetime rate.
  const divergence =
    lifetimeDailyRate > 0 ? Math.abs(recentDailyRate - lifetimeDailyRate) / lifetimeDailyRate : 1;
  let confidence: RefillEstimate["confidence"] = "medium";
  if (recentSpanDays >= 14 && divergence < 0.4) confidence = "high";
  else if (recentSpanDays < 7 || divergence > 1) confidence = "low";

  return {
    ...base,
    status: "ok",
    daysUntilRefill: Math.floor(daysPoint),
    daysUntilRefillSoonest: Math.floor(daysSoonest),
    daysUntilRefillLatest: Math.floor(daysLatest),
    refillByDate: toDateOnly(addDaysToDate(now, daysPoint)),
    refillBySoonest: toDateOnly(addDaysToDate(now, daysSoonest)),
    refillByLatest: toDateOnly(addDaysToDate(now, daysLatest)),
    confidence,
  };
}

/**
 * Calculate consumption analytics
 */
export function calculateConsumptionAnalytics(
  readings: TankReading[],
  deliveries: Delivery[],
  refillOpts: RefillOptions = {}
): ConsumptionAnalytics | null {
  if (readings.length < 2) return null;

  const dailyData = calculateDailyConsumption(readings, deliveries);
  if (dailyData.length === 0) return null;

  const totalGallons = dailyData.reduce((sum, day) => sum + day.gallonsUsed, 0);
  const totalCost = dailyData.reduce((sum, day) => sum + day.cost, 0);

  // Use actual calendar span between first and last reading, not just days with consumption.
  // Otherwise zero-consumption days (flat tank level) are excluded and the average is inflated.
  const sortedReadings = [...readings].sort(
    (a, b) => new Date(a.scrapedAt).getTime() - new Date(b.scrapedAt).getTime()
  );
  const firstDate = new Date(sortedReadings[0].scrapedAt);
  const lastDate = new Date(sortedReadings[sortedReadings.length - 1].scrapedAt);
  const calendarDays = Math.max(1, Math.round((lastDate.getTime() - firstDate.getTime()) / (1000 * 60 * 60 * 24)));

  const dailyAverage = totalGallons / calendarDays;
  const weeklyAverage = dailyAverage * 7;
  const monthlyAverage = dailyAverage * 30;

  // Get current tank level
  const latestReading = [...readings].sort(
    (a, b) => new Date(b.scrapedAt).getTime() - new Date(a.scrapedAt).getTime()
  )[0];

  const currentGallons = parseFloat(latestReading.remainingGallons);
  const estimatedDaysUntilEmpty = dailyAverage > 0 ? Math.floor(currentGallons / dailyAverage) : 0;

  // Cost since last delivery
  const latestDelivery = deliveries.length > 0
    ? [...deliveries].sort((a, b) => new Date(b.deliveryDate).getTime() - new Date(a.deliveryDate).getTime())[0]
    : null;

  let costSinceLastDelivery = 0;
  let avgCostPerDay = 0;

  if (latestDelivery) {
    const readingsSinceDelivery = readings.filter(
      (r) => new Date(r.scrapedAt) >= new Date(latestDelivery.deliveryDate)
    );
    const dailySinceDelivery = calculateDailyConsumption(readingsSinceDelivery, deliveries);
    costSinceLastDelivery = dailySinceDelivery.reduce((sum, day) => sum + day.cost, 0);
    avgCostPerDay = dailySinceDelivery.length > 0 ? costSinceLastDelivery / dailySinceDelivery.length : 0;
  }

  return {
    dailyAverage,
    weeklyAverage,
    monthlyAverage,
    estimatedDaysUntilEmpty,
    costSinceLastDelivery,
    avgCostPerDay,
    refillEstimate: calculateRefillEstimate(readings, deliveries, refillOpts),
  };
}

/**
 * Calculate statistics for the last 28 days
 */
export function calculateLast28DaysStats(
  readings: TankReading[],
  deliveries: Delivery[]
): Last28DaysStats {
  const twentyEightDaysAgo = new Date();
  twentyEightDaysAgo.setDate(twentyEightDaysAgo.getDate() - 28);

  const recentReadings = readings.filter(
    (r) => new Date(r.scrapedAt) >= twentyEightDaysAgo
  );

  const dailyData = calculateDailyConsumption(recentReadings, deliveries);

  const totalGallons = dailyData.reduce((sum, day) => sum + day.gallonsUsed, 0);
  const totalCost = dailyData.reduce((sum, day) => sum + day.cost, 0);
  const daysWithData = dailyData.length;

  return {
    totalGallons,
    totalCost,
    avgDailyGallons: daysWithData > 0 ? totalGallons / daysWithData : 0,
    avgDailyCost: daysWithData > 0 ? totalCost / daysWithData : 0,
    daysWithData,
  };
}

/**
 * Calculate weekly consumption aggregation
 */
export function calculateWeeklyConsumption(
  readings: TankReading[],
  deliveries: Delivery[]
): WeeklyConsumption[] {
  if (readings.length < 2) return [];

  const dailyData = calculateDailyConsumption(readings, deliveries);

  // Determine the full date range from readings (not just consumption days)
  const sortedReadings = [...readings].sort(
    (a, b) => new Date(a.scrapedAt).getTime() - new Date(b.scrapedAt).getTime()
  );
  const firstDate = new Date(sortedReadings[0].scrapedAt);
  const lastDate = new Date(sortedReadings[sortedReadings.length - 1].scrapedAt);

  // Build a map of consumption by week from daily data
  const weeklyMap = new Map<string, {
    start: Date;
    end: Date;
    gallons: number;
    cost: number;
    days: number;
    totalPrice: number;
  }>();

  // First, create entries for ALL weeks in the readings range (including zero-consumption weeks)
  const weekCursor = new Date(firstDate);
  weekCursor.setDate(weekCursor.getDate() - weekCursor.getDay()); // Start of first week (Sunday)
  weekCursor.setHours(0, 0, 0, 0);

  while (weekCursor <= lastDate) {
    const weekKey = weekCursor.toISOString().split('T')[0];
    const weekEnd = new Date(weekCursor);
    weekEnd.setDate(weekCursor.getDate() + 6);
    weeklyMap.set(weekKey, {
      start: new Date(weekCursor),
      end: weekEnd,
      gallons: 0,
      cost: 0,
      days: 0,
      totalPrice: 0,
    });
    weekCursor.setDate(weekCursor.getDate() + 7);
  }

  // Then fill in actual consumption data
  dailyData.forEach((day) => {
    const date = new Date(day.date);
    const weekStart = new Date(date);
    weekStart.setDate(date.getDate() - date.getDay());
    const weekKey = weekStart.toISOString().split('T')[0];

    const week = weeklyMap.get(weekKey);
    if (week) {
      week.gallons += day.gallonsUsed;
      week.cost += day.cost;
      week.days++;
      week.totalPrice += day.pricePerGallon * day.gallonsUsed;
    }
  });

  const weeklyData: WeeklyConsumption[] = [];
  weeklyMap.forEach((week) => {
    weeklyData.push({
      weekStart: week.start.toISOString().split('T')[0],
      weekEnd: week.end.toISOString().split('T')[0],
      gallonsUsed: week.gallons,
      cost: week.cost,
      avgPricePerGallon: week.gallons > 0 ? week.totalPrice / week.gallons : 0,
      daysInWeek: week.days,
    });
  });

  // Sort ascending (oldest first) so charts display time left-to-right
  return weeklyData.sort(
    (a, b) => new Date(a.weekStart).getTime() - new Date(b.weekStart).getTime()
  );
}
