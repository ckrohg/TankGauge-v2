import type { Delivery, TankReading } from "../src/schema.ts";

export function reading(
  id: string,
  scrapedAt: string | Date,
  gallons: string | number,
  price: string | null = "2.50",
  level = "50",
): TankReading {
  return {
    id,
    userId: "test-user",
    scrapedAt: new Date(scrapedAt),
    remainingGallons: String(gallons),
    pricePerGallon: price,
    levelPercentage: level,
    tankCapacity: "500",
    tankfarmLastUpdate: null,
  };
}

export function delivery(
  id: string,
  deliveryDate: string | Date,
  gallons: string | number,
  price: string,
): Delivery {
  return {
    id,
    userId: "test-user",
    deliveryDate: new Date(deliveryDate),
    amountGallons: String(gallons),
    pricePerGallon: price,
    totalCost: String(Number(gallons) * Number(price)),
    scrapedAt: new Date(deliveryDate),
  };
}
