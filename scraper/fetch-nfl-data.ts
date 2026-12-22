import type { Conference, Standings, PlayoffPicture, PlayoffTeam, ScheduleMatch, TeamGame, Ranking } from '../src/types/football.ts';

import puppeteer from 'puppeteer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { SEASON_YEAR, WEEK_SCHEDULE, getCurrentWeekNumber, PLAYOFF_PICTURE_MIN_WEEK } from './config.ts';
import { assertValid, validateSchedule, validatePlayoffPicture } from './validate.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TARGET_URL = 'https://www.nfl.com/standings/playoff-picture';
const WEEK_MATCHES_TIMEOUT = 15000;

const TEAMS_CONF: Record<string, Conference> = {
    // AFC
    'Bills': 'AFC', 'Dolphins': 'AFC', 'Patriots': 'AFC', 'Jets': 'AFC',
    'Ravens': 'AFC', 'Bengals': 'AFC', 'Browns': 'AFC', 'Steelers': 'AFC',
    'Texans': 'AFC', 'Colts': 'AFC', 'Jaguars': 'AFC', 'Titans': 'AFC',
    'Broncos': 'AFC', 'Chiefs': 'AFC', 'Raiders': 'AFC', 'Chargers': 'AFC',
    // NFC
    'Cowboys': 'NFC', 'Giants': 'NFC', 'Eagles': 'NFC', 'Commanders': 'NFC',
    'Packers': 'NFC', 'Lions': 'NFC', 'Vikings': 'NFC', 'Bears': 'NFC',
    'Falcons': 'NFC', 'Panthers': 'NFC', 'Saints': 'NFC', 'Buccaneers': 'NFC',
    'Cardinals': 'NFC', 'Rams': 'NFC', '49ers': 'NFC', 'Seahawks': 'NFC'
};

// City to Nickname Mapping
const CITY_TO_NICKNAME: Record<string, string> = {
    "Denver": "Broncos",
    "New England": "Patriots",
    "Jacksonville": "Jaguars",
    "Pittsburgh": "Steelers",
    "L.A. Chargers": "Chargers",
    "Buffalo": "Bills",
    "Houston": "Texans",
    "Indianapolis": "Colts",
    "Baltimore": "Ravens",
    "Kansas City": "Chiefs",
    "Miami": "Dolphins",
    "Cincinnati": "Bengals",
    "N.Y. Jets": "Jets",
    "Cleveland": "Browns",
    "Las Vegas": "Raiders",
    "Tennessee": "Titans",
    "L.A. Rams": "Rams",
    "Green Bay": "Packers",
    "Philadelphia": "Eagles",
    "Tampa Bay": "Buccaneers",
    "Seattle": "Seahawks",
    "San Francisco": "49ers",
    "Chicago": "Bears",
    "Detroit": "Lions",
    "Carolina": "Panthers",
    "Dallas": "Cowboys",
    "Minnesota": "Vikings",
    "Atlanta": "Falcons",
    "Arizona": "Cardinals",
    "New Orleans": "Saints",
    "Washington": "Commanders",
    "N.Y. Giants": "Giants"
};

async function scrape() {
    console.log('Launching browser...');
    const browser = await puppeteer.launch({
        headless: true,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-blink-features=AutomationControlled'
        ]
    });
    const page = await browser.newPage();
    // Kickoff times are stored in US Eastern time (src/utils/kickoff.ts), whatever the runner's zone.
    await page.emulateTimezone('America/New_York');

    // Set User Agent to avoid detection
    await page.setUserAgent({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' });

    // Enable console logging from browser
    page.on('console', msg => console.log('PAGE LOG:', msg.text()));

    console.log(`Navigating to ${TARGET_URL}...`);
    await page.setViewport({ width: 1280, height: 800 });

    // Read standings
    const standingsPath = path.join(__dirname, '../src/data/standings.json');
    const standingsRaw = fs.readFileSync(standingsPath, 'utf8');
    const standings: Standings = JSON.parse(standingsRaw);

    const currentWeekNumber = getCurrentWeekNumber();
    console.log(`Current NFL week: ${currentWeekNumber}`);

    const finalResult: PlayoffPicture = {
        bubble: { AFC: [], NFC: [] },
        eliminated: { AFC: [], NFC: [] },
        seeds: { AFC: [], NFC: [] }
    };

    try {
      if (currentWeekNumber < PLAYOFF_PICTURE_MIN_WEEK) {
        console.log(`Week ${currentWeekNumber} < ${PLAYOFF_PICTURE_MIN_WEEK}: skipping playoff picture scrape (standings aren't meaningful yet).`);
      } else {
        await page.goto(TARGET_URL, { waitUntil: 'networkidle2', timeout: 60000 });

        console.log('Page loaded. Checking for content...');

        // Debug: Log title
        const title = await page.title();
        console.log('Page Title:', title);

        // Wait a bit just in case
        await new Promise(r => setTimeout(r, 5000));

        // Check if "On The Bubble" exists
        // Scroll down to trigger lazy loading
        console.log('Scrolling down...');
        await page.evaluate(async () => {
            await new Promise<void>((resolve) => {
                let totalHeight = 0;
                const distance = 100;
                const timer = setInterval(() => {
                    const scrollHeight = document.body.scrollHeight;
                    window.scrollBy(0, distance);
                    totalHeight += distance;

                    if(totalHeight >= scrollHeight){
                        clearInterval(timer);
                        resolve();
                    }
                }, 100);
            });
        });

        // Wait a bit after scroll
        await new Promise(r => setTimeout(r, 2000));

        const hasBubble = await page.evaluate(() => {
            return document.body.innerText.includes('On The Bubble') ||
                   document.body.innerText.includes('In the Hunt');
        });

        if (!hasBubble) {
            console.log('WARNING: "On The Bubble" not found in text. Dumping partial text:');
            const text = await page.evaluate(() => document.body.innerText.substring(0, 500));
            console.log(text);
            // Don't error out immediately, maybe the text parsing will find something else or we can inspect layout
        } else {
            console.log('Found "On The Bubble" text!');
        }

        await page.waitForSelector('div'); // Wait for some content

        // Revised evaluate: Just return flat list of teams and headers
        const rawData = await page.evaluate((teamsConf) => {
            const result = {
                teams: [] as (PlayoffTeam & { conf: Conference; top: number })[],
                eliminatedTop: 100000 // default large
            };
            // Clinched teams sit under their own header, with no PLAYOFF PROBABILITY block.
            const clinchedRanges: [number, number][] = [];

            const allDivs = Array.from(document.body.querySelectorAll<HTMLElement>('*'));
            const getTop = (el: Element | null) => {
                if (!el) return 0;
                const rect = el.getBoundingClientRect();
                return (rect && rect.top !== undefined) ? rect.top + window.scrollY : 0;
            };

            // Find Eliminated Header
            const headers = allDivs.filter(el => {
                if (!el.innerText) return false;
                if (!['H2', 'H3', 'DIV'].includes(el.tagName)) return false;
                const txt = el.innerText.trim().toUpperCase();
                return txt === 'ELIMINATED';
            });
            headers.forEach(h => {
                const top = getTop(h);
                if (top > 100 && top < result.eliminatedTop) {
                    result.eliminatedTop = top; // Take the highest specific header
                }
            });

            // Each "CLINCHED A PLAYOFF SPOT" section runs until the next section header.
            const sectionTops = allDivs
                .filter(el => ['H2', 'H3'].includes(el.tagName) && el.innerText)
                .map(el => ({ top: getTop(el), text: el.innerText.trim().toUpperCase() }))
                .filter(h => h.top > 100)
                .sort((a, b) => a.top - b.top);
            sectionTops.forEach((h, i) => {
                if (!h.text.startsWith('CLINCHED')) return;
                const next = sectionTops.slice(i + 1).find(o => o.text !== h.text);
                clinchedRanges.push([h.top, next ? next.top : result.eliminatedTop]);
            });
            const isClinched = (top: number) => clinchedRanges.some(([start, end]) => top > start && top < end);

            // Find All Teams
            const mapKeys = Object.keys(teamsConf);

            allDivs.forEach(el => {
                if (el.children.length > 0) return;
                if (!el.innerText) return;
                const text = el.innerText.trim();
                const upper = text.toUpperCase();

                const match = mapKeys.find(k => upper.includes(k.toUpperCase()));
                if (match) {
                    const elTop = getTop(el);
                    if (elTop < 300) return; // Ignore banner/nav matches

                    let container = el;
                    let foundProb = false;
                    for (let i=0; i<4; i++) {
                       if (!container.parentElement) break;
                       container = container.parentElement;
                       if (container.innerText && container.innerText.includes('PLAYOFF PROBABILITY')) {
                           foundProb = true;
                           break;
                       }
                    }
                    if (!foundProb) {
                        container = el.parentElement ? (el.parentElement.parentElement || el.parentElement) : el;
                    }

                    const fullText = container.innerText || "";

                    let probability = "";
                    const percentMatch = fullText.match(/(\d+%|>\d+%|<\d+%)/);
                    if (isClinched(elTop)) {
                        probability = "Clinched";
                    } else if (percentMatch) {
                        probability = percentMatch[0];
                    } else if (fullText.toLowerCase().includes('clinched') || fullText.toLowerCase().includes('division')) {
                        probability = "Clinched";
                    }

                    const recordMatch = fullText.match(/(\d+-\d+(?:-\d+)?)/);
                    const record = recordMatch ? recordMatch[0] : "";

                    if (!record && !probability) return;

                    let trend = "0";
                    let trendDirection = "same";
                    const arrow = container.querySelector('[class*="Changearrow"], [data-testid*="arrow"]');
                     if (arrow) {
                        if (arrow.getAttribute('class')?.includes('Up') || arrow.innerHTML.includes('Up')) trendDirection = 'up';
                        if (arrow.getAttribute('class')?.includes('Down') || arrow.innerHTML.includes('Down')) trendDirection = 'down';
                        const arrowParent = arrow.parentElement;
                        const numberEl = arrowParent ? arrowParent.innerText.match(/\d+/) : null;
                        if (numberEl) trend = numberEl[0];
                    } else if (fullText.includes('--')) {
                        trendDirection = 'same';
                    }

                    result.teams.push({
                        name: match, // Nickname
                        conf: teamsConf[match],
                        top: getTop(el),
                        record,
                        probability,
                        trend,
                        trendDirection
                    });
                }
            });
            return result;
        }, TEAMS_CONF);

        const scrapedTeams = rawData.teams;
        const processedTeams = new Set();

        // 1. Process Seeds from Standings (Users Rule: Top 7)
        (['AFC', 'NFC'] as const).forEach(conf => {
            const top7 = standings[conf].slice(0, 7);
            top7.forEach(sTeam => {
                const nickname = CITY_TO_NICKNAME[sTeam.team] || sTeam.team;
                // Find in scraped
                const match = scrapedTeams.find(t => t.name === nickname || t.name === sTeam.team);

                finalResult.seeds[conf].push({
                    name: nickname,
                    record: match ? match.record : sTeam.record.substring(0, sTeam.record.lastIndexOf('-')), // remove ties from 0-0-0 if needed, usually scraped is 0-0
                    probability: match ? match.probability : "100%", // Default if seeded
                    trend: match ? match.trend : "0",
                    trendDirection: match ? match.trendDirection : "same"
                });
                if (match) processedTeams.add(match.name);
            });
        });

        // 2. Process Remaining Teams
        scrapedTeams.forEach(team => {
            if (processedTeams.has(team.name)) return;
            processedTeams.add(team.name); // prevent dupes

            const section = team.top > rawData.eliminatedTop ? 'eliminated' : 'bubble';
            finalResult[section][team.conf].push(team);
        });

        // Dedup logic if needed - usually set handles it but finding multiple entries on page might cause dupes in scrapedTeams
        // We iterate scrapedTeams once, so if "Colts" appears twice, we might add it twice.
        // Let's unique by name in final result
        const unique = <T extends { name: string }>(arr: T[]) => {
             const seen = new Set();
             return arr.filter(t => {
                 if (seen.has(t.name)) return false;
                 seen.add(t.name);
                 return true;
             });
        };

        // 2b. Sorting Helper
        const parseProbability = (probStr?: string) => {
            if (!probStr) return -1;
            if (probStr === 'Clinched') return 101;
            if (probStr.includes('<1')) return 0.5; // Treat <1% as 0.5%
            if (probStr.includes('>99')) return 99.5;
            const num = parseInt(probStr.replace(/\D/g, ''), 10);
            return isNaN(num) ? -1 : num;
        };

        const parseRecord = (recStr?: string) => {
             // 9-4-0 -> win percentage
             if (!recStr) return 0;
             const parts = recStr.split('-').map(n => parseInt(n, 10));
             const w = parts[0] || 0;
             const l = parts[1] || 1; // avoid div by zero if 0-0
             const t = parts[2] || 0;
             const total = w + l + t;
             if (total === 0) return 0;
             return (w + 0.5 * t) / total;
        };

        const sortTeams = (teams: PlayoffTeam[]) => {
            return teams.sort((a, b) => {
                // 1. Sort by Probability Descending
                const pA = parseProbability(a.probability);
                const pB = parseProbability(b.probability);

                if (pA !== pB) return pB - pA;

                // 2. Sort by Record (Win %) Descending
                const rA = parseRecord(a.record);
                const rB = parseRecord(b.record);

                return rB - rA;
            });
        };

        (['AFC', 'NFC'] as const).forEach(conf => {
            finalResult.bubble[conf] = unique(finalResult.bubble[conf]);
            finalResult.eliminated[conf] = unique(finalResult.eliminated[conf]);
            finalResult.seeds[conf] = unique(finalResult.seeds[conf]);

            // Apply sorting
            finalResult.bubble[conf] = sortTeams(finalResult.bubble[conf]);
            // finalResult.eliminated[conf] = sortTeams(finalResult.eliminated[conf]); // Eliminated usually sorted by draft order (reverse record), but let's keep win% for now or just trust scraping order?
            // Eliminated teams are better sorted by "best record" at top, closest to not being eliminated.
            finalResult.eliminated[conf] = sortTeams(finalResult.eliminated[conf]);
        });
      }

        // 3. Scrape the full season schedule (all 18 regular season weeks)
        const now = new Date();
        const WEEKS = WEEK_SCHEDULE.map(w => w.id);

        console.log(`Current Date: ${now.toISOString()}`);
        console.log(`Scraping all ${WEEKS.length} weeks: ${WEEKS.join(', ')}`);

        const allMatches: (ScheduleMatch & { week: string })[] = [];

        for (const week of WEEKS) { // week is REG1, REG2...
            // Page navigation uses "week-N" (nfl.com/schedules by-week route); game hrefs use "reg-N".
            const weekNum = week.replace('REG', '');
            const pageSlug = `week-${weekNum}`;
            const gameSlug = `reg-${weekNum}`;
            const SCHEDULE_URL = `https://www.nfl.com/schedules/${SEASON_YEAR}/by-week/${pageSlug}`;
            console.log(`Navigating to ${SCHEDULE_URL}...`);
            await page.goto(SCHEDULE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });

            // Debug: Check where we actually landed
            const currentUrl = page.url();
            console.log(`Landed on: ${currentUrl}`);

            // Simple wait for hydration
            await new Promise(r => setTimeout(r, 1500));

            const readMatches = () => page.evaluate((currentWeek, currentSlug) => {
                const matches: (ScheduleMatch & { week: string })[] = [];
                const seenConfig = new Map<string, number>(); // "teamA-at-teamB" -> index in matches

                const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/games/"]'));
                links.forEach(a => {
                    const href = a.getAttribute('href') || '';
                    // href format: /games/away-at-home-2025-reg-15
                    // Capture the week part at the end
                    const match = href.match(/\/games\/([a-z0-9-]+)-at-([a-z0-9-]+)-\d{4}-([a-z0-9-]+)/);
                    if (match) {
                        const away = match[1];
                        const home = match[2];
                        const weekPart = match[3];

                        // Strict check: The URL must belong to the current week we are looking at
                        if (weekPart !== currentSlug) return;

                        const key = `${away}-at-${home}`;

                        // Link text looks like "Away at Home, Thursday, October 8th, 8:15 PM, GamePass"
                        // (future game) or "Away 31, Home 41, FINAL, Thursday, September 17th" (played game).
                        // Games whose date is not announced yet read "Away at Home, GamePass": keep them
                        // with a null date. The "Watch Replay" duplicate link carries no date, skip it.
                        const text = a.innerText || '';
                        if (/replay/i.test(text)) return;
                        const dateMatch = text.match(/([A-Za-z]+), ([A-Za-z]+ \d{1,2})(?:st|nd|rd|th)/);

                        const timeMatch = text.match(/(\d{1,2}:\d{2}\s?[AP]M)/);
                        const final = /\bFINAL\b/i.test(text);
                        // Scores follow each team name, before FINAL (also FINAL/OT).
                        // Anchoring to commas avoids treating the 49ers name as a score.
                        const scores = final
                            ? text.match(/^\s*[^,]+?\s+(\d+)\s*,\s*[^,]+?\s+(\d+)\s*,\s*FINAL\b/i)
                            : null;

                        // A dated link wins over an undated duplicate of the same game.
                        if (seenConfig.has(key) && (!dateMatch || matches[seenConfig.get(key)!].date)) return;

                        const game = {
                            away,
                            home,
                            week: currentWeek,
                            date: dateMatch ? `${dateMatch[1]}, ${dateMatch[2]}` : null,
                            time: !final && timeMatch ? timeMatch[1] : null,
                            final,
                            awayScore: scores ? Number(scores[1]) : null,
                            homeScore: scores ? Number(scores[2]) : null,
                        };
                        if (seenConfig.has(key)) {
                            matches[seenConfig.get(key)!] = game;
                        } else {
                            seenConfig.set(key, matches.push(game) - 1);
                        }
                    }
                });
                return matches;
            }, week, gameSlug);

            // nfl.com server-renders the games, then hydration briefly empties the list before
            // rebuilding it. Reading during that gap yields 0 games, so read again until it is back.
            let weekMatches = await readMatches();
            const deadline = Date.now() + WEEK_MATCHES_TIMEOUT;
            while (weekMatches.length === 0 && Date.now() < deadline) {
                await new Promise(r => setTimeout(r, 250));
                weekMatches = await readMatches();
            }
            console.log(`Found ${weekMatches.length} matchups in ${week}.`);
            allMatches.push(...weekMatches);
        }

        const normalizeSlug = (slug: string) => {
            // "new-england-patriots" -> "Patriots"
            const parts = slug.split('-');
            let name = parts[parts.length-1];
            // Capitalize first letter
            return name.charAt(0).toUpperCase() + name.slice(1);
        };

        // Only future weeks count as "remaining schedule" for next-opponent enrichment.
        const futureWeekIds = new Set(WEEK_SCHEDULE.filter(w => now < w.end).map(w => w.id));

        const teamSchedules: Record<string, TeamGame[]> = {};

        allMatches.filter(m => futureWeekIds.has(m.week)).forEach(m => {
            let away = normalizeSlug(m.away);
            let home = normalizeSlug(m.home);

            // Initialize arrays
            if (!teamSchedules[away]) teamSchedules[away] = [];
            if (!teamSchedules[home]) teamSchedules[home] = [];

            teamSchedules[away].push({
                opponent: home,
                location: '@',
                week: m.week,
                date: m.date,
                time: m.time
            });
            teamSchedules[home].push({
                opponent: away,
                location: 'vs',
                week: m.week,
                date: m.date,
                time: m.time
            });
        });

        // Helper to find opponent record from standings
        const getOpponentRecord = (oppName: string) => {
             // Try to find in standings (city key or direct nickname)
             // standings is { AFC: [...], NFC: [...] }
             for (const conf of ['AFC', 'NFC'] as const) {
                 const found = standings[conf].find(t => {
                     const nick = CITY_TO_NICKNAME[t.team] || t.team;
                     return nick === oppName || t.team === oppName;
                 });
                 if (found) return found.record;
             }
             return "??";
        };

        // Enriched, sorted remaining schedule per team. Independent of the playoff-picture week-8
        // gate, so it stays available for every team all season (e.g. for the "My Teams" next game).
        const enrichedTeamSchedules: Record<string, TeamGame[]> = {};
        Object.keys(teamSchedules).forEach(teamName => {
            enrichedTeamSchedules[teamName] = teamSchedules[teamName]
                .map(s => ({ ...s, opponentRecord: getOpponentRecord(s.opponent) }))
                // Sort by week number (REG10 must come after REG4, not before it lexicographically).
                .sort((a, b) => parseInt(a.week.replace('REG', ''), 10) - parseInt(b.week.replace('REG', ''), 10));
        });

        const enrichWithSchedule = (team: PlayoffTeam) => {
            team.remainingSchedule = enrichedTeamSchedules[team.name] || [];
            team.nextOpponent = team.remainingSchedule.length > 0
                ? {
                    opponent: team.remainingSchedule[0].opponent,
                    location: team.remainingSchedule[0].location,
                    date: team.remainingSchedule[0].date,
                    time: team.remainingSchedule[0].time
                }
                : null;
        };

        (['AFC', 'NFC'] as const).forEach(conf => {
            finalResult.seeds[conf].forEach(enrichWithSchedule);
            finalResult.bubble[conf].forEach(enrichWithSchedule);
            finalResult.eliminated[conf].forEach(enrichWithSchedule);
        });

        // 4. Scrape Power Rankings
        // Rankings are published before the calendar advances to the next week.
        // Discover the newest published edition for this season instead of guessing its URL.
        const indexResponse = await page.goto('https://www.nfl.com/news/series/power-rankings-news', {
            waitUntil: 'domcontentloaded', timeout: 60000
        });
        if (!indexResponse?.ok()) throw new Error('Unable to load the power rankings index.');
        await page.waitForSelector('a[href*="/news/nfl-power-rankings-week-"]');
        const latestRanking = await page.evaluate((season) => {
            return Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/news/nfl-power-rankings-week-"]'))
                .map(a => {
                    const url = new URL(a.href);
                    const match = url.pathname.match(/^\/news\/nfl-power-rankings-week-(\d+)-(\d+)-nfl-season\/?$/);
                    if (url.origin !== 'https://www.nfl.com' || !match || Number(match[2]) !== season) return null;
                    return { url: url.href, week: Number(match[1]), season };
                })
                .filter(r => r !== null)
                .sort((a, b) => b.week - a.week)[0] || null;
        }, SEASON_YEAR);
        if (!latestRanking) throw new Error(`No published power rankings found for ${SEASON_YEAR}.`);

        console.log(`Latest published Power Rankings: Week ${latestRanking.week} — ${latestRanking.url}`);
        const rankingResponse = await page.goto(latestRanking.url, { waitUntil: 'networkidle2', timeout: 60000 });
        if (!rankingResponse?.ok()) throw new Error(`Unable to load ${latestRanking.url}`);
        await new Promise(r => setTimeout(r, 2000)); // Wait for content

        // nfl.com doesn't expose stable CSS classes for ranked items (they're renamed/restructured
        // periodically), but the rendered text always follows a fixed "Rank\nN\n..." pattern, so we
        // parse document.body.innerText instead of relying on brittle selectors.
        const rankings = await page.evaluate(() => {
            const text = document.body.innerText || '';
            const results = [];
            // nfl.com may show an arrow glyph (↖/↙) on its own line before "Rank increased/decreased by"; keep it optional.
            const regex = /Rank\n(\d+)\n(?:[^\n]{1,3}\n)?(?:Rank (increased|decreased) by\n(\d+)|—\nNo Rank change)\n([^\n]+)\n(\d+-\d+(?:-\d+)?)\n\n([\s\S]*?)(?=\nRank\n\d+\n|$)/g;

            let match;
            while ((match = regex.exec(text)) !== null) {
                const [, rankStr, direction, delta, team, , blurb] = match;
                const rank = parseInt(rankStr, 10);
                if (isNaN(rank)) continue;

                let trend = "0";
                if (direction === 'increased') trend = `+${delta}`;
                else if (direction === 'decreased') trend = `-${delta}`;

                // The last items run into the article's "RELATED CONTENT" widget and the page footer.
                const cleanBlurb = blurb.split(/\n\s*RELATED CONTENT\b/i)[0].trim();

                results.push({ rank, team: team.trim(), trend, blurb: cleanBlurb });
            }

            return results;
        });

        // Deduplicate and Sort
        const uniqueRankings: Ranking[] = [];
        const seenRanks = new Set();

        // With DOM method, duplicate calls shouldn't happen, but good to be safe
        rankings.forEach(r => {
             if (!seenRanks.has(r.rank)) {
                uniqueRankings.push(r);
                seenRanks.add(r.rank);
            }
        });

        uniqueRankings.sort((a,b) => a.rank - b.rank);

        console.log(`Found ${uniqueRankings.length} unique power rankings.`);

        if (uniqueRankings.length !== 32 ||
            uniqueRankings.some((ranking, index) => ranking.rank !== index + 1) ||
            new Set(uniqueRankings.map(ranking => ranking.team)).size !== 32) {
            throw new Error(`Incomplete power rankings from ${latestRanking.url}: expected 32 teams.`);
        }
        finalResult.powerRankings = uniqueRankings;
        finalResult.powerRankingsSource = latestRanking;

        // Clean up team names
        finalResult.powerRankings.forEach(r => {
             // "Kansas City Chiefs" -> "Chiefs"
             // "Washington Commanders" -> "Commanders"
             // "San Francisco 49ers" -> "49ers"
             if (!r.team) return; // safety
             const parts = r.team.split(' ');
             const last = parts[parts.length - 1];
             r.team = last;
        });

        // Write the full season schedule (independent of playoff-picture gating, always available)
        const scheduleByWeek = WEEK_SCHEDULE.map(w => ({
            week: w.id,
            matches: allMatches
                .filter(m => m.week === w.id)
                .map(m => ({
                    home: normalizeSlug(m.home),
                    away: normalizeSlug(m.away),
                    date: m.date,
                    time: m.time,
                    final: m.final,
                    awayScore: m.awayScore,
                    homeScore: m.homeScore
                }))
        }));

        // Validate everything before touching any file, so a broken scrape never overwrites good data.
        assertValid('Schedule', validateSchedule(scheduleByWeek));
        if (currentWeekNumber >= PLAYOFF_PICTURE_MIN_WEEK) {
            assertValid('Playoff picture', validatePlayoffPicture(finalResult));
        }

        const outputPath = path.resolve(__dirname, '../src/data/playoff-picture.json');
        fs.writeFileSync(outputPath, JSON.stringify(finalResult, null, 2));
        console.log(`Successfully wrote to ${outputPath}`);

        const schedulePath = path.resolve(__dirname, '../src/data/schedule.json');
        fs.writeFileSync(schedulePath, JSON.stringify({
            season: SEASON_YEAR,
            currentWeek: currentWeekNumber,
            weeks: scheduleByWeek,
            teamSchedules: enrichedTeamSchedules
        }, null, 2));
        console.log(`Successfully wrote to ${schedulePath}`);

    } catch (e) {
        console.error('Error scraping:', e);
        process.exitCode = 1;
    } finally {
        await browser.close();
    }
}

scrape();
