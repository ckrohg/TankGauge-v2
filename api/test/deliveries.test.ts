import assert from "node:assert/strict";
import { test } from "node:test";
import { dedupeDeliveries } from "../src/utils/deliveries.ts";

// The live public.deliveries table on 2026-12-17 (read-only export): 7 rows, 3 delivery pairs stored twice.
const U = "8d2dd453-1d0f-4bb2-924b-0def42dffdf4";
const row = (id: string, date: string, gal: string, price: string, cost: string, scraped: string) => ({
  id, userId: U, deliveryDate: new Date(date), amountGallons: gal, pricePerGallon: price, totalCost: cost, scrapedAt: new Date(scraped),
});
const live = [
  row("21c6abbb", "2025-04-29T00:00:00Z", "72.80", "2.65", "192.92", "2025-11-09T00:50:28.287Z"),
  row("228afeea", "2025-04-29T00:00:00Z", "72.80", "2.65", "192.92", "2025-11-09T05:56:31.721Z"),
  row("33406921", "2026-01-13T00:00:00Z", "38.70", "2.85", "110.30", "2026-01-13T18:30:37.240Z"),
  row("d969a464", "2026-01-13T00:00:00Z", "38.70", "2.85", "110.30", "2026-01-13T19:00:43.571Z"),
  row("3732d640", "2026-02-24T00:00:00Z", "24.80", "3.15", "78.12", "2026-02-24T19:00:42.685Z"),
  row("f5d4c364", "2026-02-24T00:00:00Z", "24.80", "3.15", "78.12", "2026-02-24T18:30:37.150Z"),
  row("a9b3aa6c", "2026-10-19T00:00:00Z", "34.30", "4.79", "164.23", "2026-10-19T19:00:28.711Z"),
];
const total = (l: typeof live) => Math.round(l.reduce((s, d) => s + Number(d.totalCost) * 100, 0)) / 100;

test("the live table's 7 rows total $926.91 before the fix", () => assert.equal(total(live), 926.91));

test("deduped: 4 deliveries totalling $545.57, keeping the first-scraped row of each pair", () => {
  const out = dedupeDeliveries(live);
  assert.equal(total(out), 545.57);
  assert.deepEqual(out.map((d) => d.id), ["21c6abbb", "33406921", "f5d4c364", "a9b3aa6c"]);
});

test("order of the survivors follows the input (newest-first stays newest-first)", () => {
  const out = dedupeDeliveries([...live].reverse());
  assert.deepEqual(out.map((d) => d.id), ["a9b3aa6c", "f5d4c364", "33406921", "21c6abbb"]);
});

test("two real deliveries on the same day with different gallons or price both count", () => {
  const a = row("a", "2026-03-01T00:00:00Z", "50.00", "3.00", "150.00", "2026-03-01T18:00:00Z");
  assert.equal(dedupeDeliveries([a, { ...a, id: "b", amountGallons: "20.00", totalCost: "60.00" }]).length, 2);
  assert.equal(dedupeDeliveries([a, { ...a, id: "c", pricePerGallon: "3.10" }]).length, 2);
});

test("different people never merge; number formats (\"72.8\" vs \"72.80\") still match", () => {
  const a = row("a", "2026-03-01T00:00:00Z", "72.80", "2.65", "192.92", "2026-03-01T18:00:00Z");
  assert.equal(dedupeDeliveries([a, { ...a, id: "b", userId: "someone-else" }]).length, 2);
  assert.equal(dedupeDeliveries([a, { ...a, id: "c", amountGallons: "72.8", pricePerGallon: 2.65 }]).length, 1);
});

test("the input is not changed", () => {
  const copy = live.map((d) => ({ ...d }));
  dedupeDeliveries(live);
  assert.deepEqual(live, copy);
});
