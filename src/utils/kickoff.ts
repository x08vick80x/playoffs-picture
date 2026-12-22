import { SEASON_YEAR } from '@scraper/config.ts';

// nfl.com lists kickoffs in US Eastern time ("Monday, December 21" + "8:15 PM"; the scraper pins
// its browser to this zone). They are converted here to the visitor's time zone, which can move
// the game to another day (a Sunday night game is played on Monday in Europe).
export const SOURCE_TIME_ZONE = 'America/New_York';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
    'August', 'September', 'October', 'November', 'December'];

// Difference between the wall-clock time in `timeZone` and UTC at the given instant.
function zoneOffset(timestamp: number, timeZone: string) {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
        hour: 'numeric', minute: 'numeric',
    }).formatToParts(timestamp);
    const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(part => part.type === type)!.value);
    const wall = Date.UTC(value('year'), value('month') - 1, value('day'), value('hour'), value('minute'));
    return wall - Math.floor(timestamp / 60000) * 60000;
}

// "Monday, December 21" + "8:15 PM" -> "2026-12-22T01:15:00.000Z". Null when either part is
// missing or unreadable: the date then stays as published.
export function kickoffIso(date?: string | null, time?: string | null, season = SEASON_YEAR): string | null {
    const day = date?.match(/([A-Za-z]+) (\d{1,2})$/);
    const clock = time?.match(/^(\d{1,2}):(\d{2})\s?([AP])M$/i);
    const month = day ? MONTHS.indexOf(day[1]) : -1;
    if (!day || !clock || month < 0) return null;
    // The regular season starts in September and ends in January of the following year.
    const year = month < 6 ? season + 1 : season;
    const hour = (Number(clock[1]) % 12) + (clock[3].toUpperCase() === 'P' ? 12 : 0);
    const wall = Date.UTC(year, month, Number(day[2]), hour, Number(clock[2]));
    let timestamp = wall - zoneOffset(wall, SOURCE_TIME_ZONE);
    // A second pass settles kickoffs close to a daylight saving change.
    timestamp = wall - zoneOffset(timestamp, SOURCE_TIME_ZONE);
    return new Date(timestamp).toISOString();
}

export interface LocalKickoff { weekday: string; month: string; day: string; time: string }

// Labels stay in English like the rest of the interface; the clock follows the visitor's
// locale (24-hour in France, AM/PM in the US) and the day follows their time zone.
export function formatKickoff(iso: string, timeZone?: string, locale?: string): LocalKickoff {
    const hourCycle = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hourCycle;
    const twelveHour = hourCycle === 'h11' || hourCycle === 'h12';
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone, weekday: 'long', month: 'long', day: 'numeric',
        hour: twelveHour ? 'numeric' : '2-digit', minute: '2-digit', hourCycle: twelveHour ? 'h12' : 'h23',
    }).formatToParts(new Date(iso));
    const value = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value || '';
    return {
        weekday: value('weekday'), month: value('month'), day: value('day'),
        time: `${value('hour')}:${value('minute')}${twelveHour ? ` ${value('dayPeriod').toUpperCase()}` : ''}`,
    };
}

// Date and time of a game for display: localized when its kickoff is known, as published otherwise.
export function localGameTime(date?: string | null, time?: string | null, timeZone?: string, locale?: string) {
    const iso = kickoffIso(date, time);
    if (!iso) return { date: date || null, time: time || null };
    const local = formatKickoff(iso, timeZone, locale);
    return { date: `${local.weekday}, ${local.month} ${local.day}`, time: local.time };
}

// Static markup is rendered in Eastern time; rewrite it once in the browser. Elements carry
// data-kickoff (ISO) and data-kickoff-part="date" (compact "Monday, Dec 22") or "time".
export function localizeKickoffs(root: ParentNode = document) {
    root.querySelectorAll<HTMLElement>('[data-kickoff]').forEach(el => {
        const local = formatKickoff(el.dataset.kickoff!);
        el.textContent = el.dataset.kickoffPart === 'date'
            ? `${local.weekday}, ${local.month.slice(0, 3)} ${local.day}`
            : local.time;
    });
}
