import type { Tone } from "./copy";

/*
 * The numbers behind the charts and tables, and the two calculations LittlePress does with them:
 * a difference and a change rate between this period and the one before. Week 38 and week 39 are
 * the example's last week and this week; the earlier weeks of the quarter are made up for the page.
 */

/** (current − previous) ÷ previous, written the way the reports on the page write it: "+10.5%". */
export function changeRate(current: number, previous: number): string {
  const rounded = Math.round(((current - previous) / previous) * 1000) / 10;
  const sign = rounded > 0 ? "+" : rounded < 0 ? "−" : "";
  return `${sign}${Math.abs(rounded).toFixed(1)}%`;
}

export const toneOf = (current: number, previous: number): Tone => (current > previous ? "up" : current < previous ? "down" : "flat");

export type Week = { week: number; sales: number; orders: number; profit: number; ads: number };

export const quarter: Week[] = [
  { week: 27, sales: 15820, orders: 1002, profit: 6010, ads: 360 },
  { week: 28, sales: 16240, orders: 1031, profit: 6180, ads: 380 },
  { week: 29, sales: 15960, orders: 1014, profit: 6090, ads: 350 },
  { week: 30, sales: 16710, orders: 1058, profit: 6350, ads: 390 },
  { week: 31, sales: 17180, orders: 1084, profit: 6520, ads: 400 },
  { week: 32, sales: 16930, orders: 1071, profit: 6430, ads: 380 },
  { week: 33, sales: 16380, orders: 1040, profit: 6240, ads: 370 },
  { week: 34, sales: 16850, orders: 1066, profit: 6410, ads: 390 },
  { week: 35, sales: 17320, orders: 1092, profit: 6590, ads: 410 },
  { week: 36, sales: 17060, orders: 1079, profit: 6480, ads: 400 },
  { week: 37, sales: 16240, orders: 1030, profit: 6170, ads: 370 },
  { week: 38, sales: 16500, orders: 1045, profit: 6270, ads: 380 },
  { week: 39, sales: 18640, orders: 1139, profit: 6150, ads: 720 },
];

export const quarterTotals = {
  sales: quarter.reduce((sum, week) => sum + week.sales, 0),
  orders: quarter.reduce((sum, week) => sum + week.orders, 0),
  profit: quarter.reduce((sum, week) => sum + week.profit, 0),
  ads: quarter.reduce((sum, week) => sum + week.ads, 0),
};
