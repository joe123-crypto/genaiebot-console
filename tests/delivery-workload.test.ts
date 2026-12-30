import { expect, it } from "vitest";
import { completionPercent, deliveryWorkload, distributionEvenness } from "@/src/domains/random-delivery";
import { randomDelivery, workloadDelivery } from "./random-delivery-fixture";

it("measures evenness across assigned accounts, including those with no confirmations", () => {
  expect(distributionEvenness([])).toBeNull();
  expect(distributionEvenness([8])).toBeNull();
  expect(distributionEvenness([0, 0])).toBeNull();
  expect(distributionEvenness([10, 0])).toBe(0);
  expect(distributionEvenness([9, 1])).toBe(47);
  for (const n of [3, 10, 50]) expect(distributionEvenness(Array(n).fill(7))).toBe(100);
});

it("uses the weighted workspace total and separates account IDs by platform", () => {
  expect(deliveryWorkload(randomDelivery)).toBeNull();
  expect(completionPercent(0, 0)).toBeNull();
  expect(deliveryWorkload(workloadDelivery)).toEqual({
    assigned: 12, confirmed: 4, progress: 33,
    evenness: [{ platform: "whatsapp", score: 100 }, { platform: "facebook", score: null }, { platform: "telegram", score: null }],
  });
});
