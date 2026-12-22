import type { TeamGame } from '@/types/football.ts';
import { escapeHtml } from '@/utils/escape-html.ts';
import { renderLogo } from '@/components/atoms/Logo/Logo.ts';
import { localGameTime } from '@/utils/kickoff.ts';

// "Sunday, November 8" -> { day: "Sun", date: "Nov 8" }
function splitDate(value?: string | null) {
    const [weekday, rest] = (value || '').split(', ');
    if (!rest) return null;
    const [month, dayNumber] = rest.split(' ');
    return { day: weekday.slice(0, 3), date: `${month.slice(0, 3)} ${dayNumber}` };
}

export function renderGameItem(game: TeamGame, { next = false } = {}) {
    const local = localGameTime(game.date, game.time);
    const parts = splitDate(local.date);
    const when = parts
        ? `<span class="game-item__day">${escapeHtml(parts.day)}</span><span class="game-item__date">${escapeHtml(parts.date)}</span>`
        : `<span class="game-item__day">Week</span><span class="game-item__date">${escapeHtml(String(game.week).replace(/^REG/, ''))}</span>`;

    return `<div class="game-item${next ? ' game-item--next' : ''}">
        <div class="game-item__when">${when}</div>
        ${renderLogo(game.opponent, { className: 'game-item__logo' })}
        <div class="game-item__info">
            <span class="game-item__opp-name">${escapeHtml(game.opponent)}</span>
            <span class="game-item__meta">${game.location === 'vs' ? 'Home' : 'Away'}${local.time ? ` • ${escapeHtml(local.time)}` : ''}</span>
        </div>
        <span class="game-item__opp-record">${escapeHtml(game.opponentRecord || '??')}</span>
    </div>`;
}
