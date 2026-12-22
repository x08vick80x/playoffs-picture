import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kickoffIso, formatKickoff, localGameTime } from '@/utils/kickoff.ts';

test('Eastern kickoffs convert to UTC across daylight saving and the new year', () => {
    assert.equal(kickoffIso('Thursday, October 8', '8:15 PM', 2026), '2026-10-09T00:15:00.000Z');
    assert.equal(kickoffIso('Monday, December 21', '8:15 PM', 2026), '2026-12-22T01:15:00.000Z');
    assert.equal(kickoffIso('Sunday, January 3', '1:00 PM', 2026), '2027-01-03T18:00:00.000Z');
    assert.equal(kickoffIso('Sunday, November 1', '12:00 PM', 2026), '2026-11-01T17:00:00.000Z');
    assert.equal(kickoffIso('Sunday, November 8', null), null);
    assert.equal(kickoffIso(null, '1:00 PM'), null);
});

test('Kickoffs follow the visitor time zone and clock', () => {
    const iso = kickoffIso('Monday, December 21', '8:15 PM', 2026)!;
    assert.deepEqual(formatKickoff(iso, 'Europe/Paris', 'fr-FR'),
        { weekday: 'Tuesday', month: 'December', day: '22', time: '02:15' });
    assert.deepEqual(formatKickoff(iso, 'America/Los_Angeles', 'en-US'),
        { weekday: 'Monday', month: 'December', day: '21', time: '5:15 PM' });
    assert.deepEqual(localGameTime('Sunday, December 27', null, 'Europe/Paris', 'fr-FR'),
        { date: 'Sunday, December 27', time: null });
});
