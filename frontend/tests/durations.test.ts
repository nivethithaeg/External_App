import { describe, expect, it } from 'vitest';
import { bookableDurations, DURATIONS } from '../src/lib/utils';

describe('booking lengths a customer can pick', () => {
  const area = (slot: number, min: number) => ({ slot_minutes: slot, min_duration_minutes: min });
  it('are 30 minutes, then 1 to 5 hours', () => { expect([...DURATIONS]).toEqual([30, 60, 120, 180, 240, 300]); });
  it('an area with 30-minute slots offers every standard length', () => { expect(bookableDurations(area(30, 30))).toEqual([30, 60, 120, 180, 240, 300]); });
  it('starts at the shortest booking; there is no longest booking', () => { expect(bookableDurations(area(30, 120))).toEqual([120, 180, 240, 300]); });
  it('hourly slots start at 1 hour; 2-hour slots offer only whole 2-hour steps', () => {
    expect(bookableDurations(area(60, 60))).toEqual([60, 120, 180, 240, 300]);
    expect(bookableDurations(area(120, 120))).toEqual([120, 240]);
  });
  it('keeps an unusual older setup working', () => { expect(bookableDurations(area(90, 90))).toEqual([90, 180]); });
});
