// @purpose Drop deliveries that were stored twice before they are shown or used in cost maths. Two scrape passes
// (Billing tab and dashboard, ~30 min apart) inserted the same delivery as two rows: 3 pairs in the live table as of
// 2026-12-17, which made the delivery total $926.91 instead of $545.57. This only changes what is read; no stored
// row is deleted (the table lives in the shared 6bb Supabase project). Pure, no imports.

export interface DeliveryLike {
  userId: string;
  deliveryDate: Date | string;
  amountGallons: string | number;
  pricePerGallon: string | number;
  totalCost: string | number;
  scrapedAt: Date | string;
}

const day = (d: Date | string) => new Date(d).toISOString().slice(0, 10);
const cents = (v: string | number) => Math.round(Number(v) * 100);

// Same person, same delivery day, same gallons and same price per gallon = the same delivery. Keeps the first-scraped
// row of each group and the input order of the survivors.
export function dedupeDeliveries<T extends DeliveryLike>(list: T[]): T[] {
  const keep = new Map<string, T>();
  for (const d of list) {
    const key = `${d.userId}|${day(d.deliveryDate)}|${cents(d.amountGallons)}|${cents(d.pricePerGallon)}`;
    const prev = keep.get(key);
    if (!prev || new Date(d.scrapedAt).getTime() < new Date(prev.scrapedAt).getTime()) keep.set(key, d);
  }
  const survivors = new Set(keep.values());
  return list.filter((d) => survivors.has(d));
}
