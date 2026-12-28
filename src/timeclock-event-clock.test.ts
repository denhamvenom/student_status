import { describe, expect, it } from 'vitest';
import { eventQueryTime, eventAvailableAt, calendarStaleAt, skippedEntriesNotice } from '../apps/timeclock/src/eventClock';

describe('Timeclock stable live-query clock', () => {
  it('reduces 240 different query arguments to one during a quiet hour', () => {
    const start = Date.parse('2026-10-21T15:00:00Z');
    const ticks = Array.from({length: 240}, (_, i) => start + i * 15000);
    expect(new Set(ticks).size).toBe(240);
    expect(new Set(ticks.map(eventQueryTime)).size).toBe(1);
  });
  it('changes the day anchor at Chicago midnight, including DST days', () => {
    for (const midnight of ['2026-10-22T05:00:00Z','2026-11-02T06:00:00Z','2027-03-15T05:00:00Z']) {
      const at = Date.parse(midnight);
      expect(eventQueryTime(at)).toBe(at);
      expect(eventQueryTime(at - 1)).not.toBe(at);
    }
  });
  it('expires buttons and stale-calendar status locally while preserving cancellation and closure', () => {
    const event = { available: true, state: 'unopened', allDay: false, scheduledEnd: 1000, effectiveEnd: null };
    expect(eventAvailableAt(event, 999)).toBe(true);
    expect(eventAvailableAt(event, 1000)).toBe(false);
    expect(eventAvailableAt({...event, allDay: true}, 1000)).toBe(true);
    expect(eventAvailableAt({...event, available: false}, 999)).toBe(false);
    expect(eventAvailableAt({...event, state: 'closed'}, 999)).toBe(false);
    expect(eventAvailableAt({...event, state: 'open', effectiveEnd: 2000}, 1999)).toBe(true);
    expect(eventAvailableAt({...event, state: 'open', effectiveEnd: 2000}, 2000)).toBe(false);
    const success = Date.parse('2026-10-21T11:00:00Z');
    const calendar = { configured: true, error: null, lastSuccessAt: success };
    expect(calendarStaleAt(calendar, success + 60 * 60_000 - 1)).toBe(false);
    expect(calendarStaleAt(calendar, success + 60 * 60_000)).toBe(true);
    expect(calendarStaleAt({...calendar,error:'sync failed'},success)).toBe(true);
  });
});

describe('Timeclock skipped Calendar entries', () => {
  const several = "3 entries on Team Calendar were skipped because they couldn't be read. Everything else is up to date. In Google Calendar, make sure each one has a title and ends after it starts. Then select Refresh Calendar.";
  it.each([
    ['none', { skippedEntries: 0 }, false, null],
    ['a backend without the field', {}, false, null],
    ['one', { skippedEntries: 1 }, false, "1 entry on Team Calendar was skipped because it couldn't be read. Everything else is up to date. In Google Calendar, make sure it has a title and ends after it starts. Then select Refresh Calendar."],
    ['several', { skippedEntries: 3 }, false, several],
    ['one while updates are late', { skippedEntries: 1 }, true, null],
  ])('words the notice for %s', (_case, calendar, late, notice) => {
    expect(skippedEntriesNotice(calendar, late)).toBe(notice);
  });
});
