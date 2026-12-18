import { describe, expect, it } from 'vitest';
import { buildPrices, slotStarts, toRules, type Day } from '../src/lib/schedule';

const fri: Day = { dayOfWeek: 5, openTime: '22:00', closeTime: '02:00', isClosed: false };

describe('a day open past midnight', () => {
  it('has slots after midnight, counted on from 24:00', () => {
    expect(slotStarts(fri, 60)).toEqual([1320, 1380, 1440, 1500]);
  });
  it("saves one price per side of midnight, the after-midnight part at its clock time, and reads it back", () => {
    const prices = { all: { 5: { 1320: 600, 1380: 600, 1440: 600, 1500: 600 } } };
    const rules = toRules(prices, [fri], 60);
    expect(rules).toEqual([
      { sportId: null, dayType: 'all', dayOfWeek: 5, startTime: '22:00', endTime: '24:00', pricePerHour: 600 },
      { sportId: null, dayType: 'all', dayOfWeek: 5, startTime: '00:00', endTime: '02:00', pricePerHour: 600 },
    ]);
    expect(buildPrices(rules, [fri], ['all'], 60)).toEqual(prices);
  });
});
