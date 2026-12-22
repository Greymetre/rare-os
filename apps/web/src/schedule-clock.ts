// A working minute of the schedule axis -> the date and clock time it falls on.
//
// This is the screen's half of `clockOf`/`stampOf` in packages/engines/shift.mjs: the engine turns
// a minute into a stored timestamp, this turns the same minute into what the Scheduler prints. The
// blocks are schedule_plants.shifts, [{ offset, minutes, start }], the same array the engine reads.
//
// Kept apart from schedule.tsx so it can be tested without a browser.

export type ShiftBlock = { offset?: number; minutes: number; start: number };
export type ClockHeader = {
  day_minutes?: number | string;
  dates?: string[];
  shifts?: ShiftBlock[];
};

// A night shift runs past midnight: a plant working 06:00-06:00 in three blocks puts a job's finish
// at clock minute 1700, which is 04:20 of the NEXT day. Until 22 Dec 2026 this read `t % 1440` and
// printed the day's own date beside it, so Hosur's Scheduler showed finishes at 04:20 against a
// release of 06:00 the same morning -- a finish three hours before its own start. The stored
// timestamps were right all along; only this line was wrong.
//
// The extra days are added to the CALENDAR date, not to the index of `dates`. `dates` lists working
// days, so stepping the index would push a Friday night's tail onto Monday whenever the weekend is
// closed. The engine gets this right by adding minutes to a date in SQL; this does the same in JS.
function addDays(date: string, days: number) {
  if (!days) return date;
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function clock(header: ClockHeader | null | undefined, minute: number | string | null) {
  if (minute === null || minute === undefined || !header?.day_minutes) return '—';
  const m = Number(minute);
  const D = Number(header.day_minutes);
  if (!(D > 0) || Number.isNaN(m)) return '—';
  const dates = header.dates ?? [];
  const day = Math.min(Math.max(dates.length - 1, 0), Math.max(0, Math.floor(m / D + 1e-9)));
  let offset = m - day * D;
  let t = 0;
  for (const s of header.shifts ?? []) {
    if (offset <= s.minutes + 1e-9) {
      t = s.start + offset;
      break;
    }
    offset -= s.minutes;
    t = s.start + s.minutes;
  }
  // Rounded to the whole minute the same way the engine rounds, so the Scheduler and the shift
  // schedule never disagree by a minute about when a lot starts.
  const whole = Math.round(t);
  const clockMinute = ((whole % 1440) + 1440) % 1440;
  const hh = String(Math.floor(clockMinute / 60)).padStart(2, '0'),
    mm = String(clockMinute % 60).padStart(2, '0');
  const base = dates[day];
  const date = base ? addDays(base, Math.floor(whole / 1440)) : '';
  return `${date} ${hh}:${mm}`.trim();
}
