import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY_STATUSES,
  datesBetween,
  dayStatus,
  leaveDays,
  minutesOfDay,
  monthlyRegister,
  notStartedAfter,
  weekdayOf,
  workedMinutes,
} from '../packages/engines/attendance.mjs';
import { MASTER_KINDS, validateMaster } from '../packages/schema/masters.mjs';
import { IMPORT_KINDS, templateCsv } from '../packages/schema/imports.mjs';
import { permissions, requiredPermissions } from '../packages/schema/permissions.mjs';

const ATTENDANCE_KINDS = ['work_types', 'shifts'];

// The shift the milestone's own acceptance test is written against: 09:30 start, ten minutes of
// grace, half a day below four hours, and nothing at all below an hour.
const shift = {
  starts_at: '09:30',
  ends_at: '18:00',
  grace_minutes: 10,
  half_day_minutes: 240,
  min_minutes: 60,
  week_off: 'SUN',
};

const punch = (start, end) => ({ work_date: '2026-11-18', start_time: start, end_time: end });

test('the milestone acceptance: 09:45 is late, ending 13:00 is a half day, approved leave settles the day', () => {
  // 09:45 is past 09:30 plus ten minutes of grace, and a full day's work after it.
  const late = dayStatus({ date: '2026-11-18', punch: punch('09:45', '18:00'), shift });
  assert.equal(late.status, 'LATE');
  assert.equal(late.late, true);

  // The same arrival, ended at 13:00: three and a quarter hours is half a day, not a late day.
  const half = dayStatus({ date: '2026-11-18', punch: punch('09:45', '13:00'), shift });
  assert.equal(half.status, 'HALF_DAY');
  assert.equal(half.workedMinutes, 195);
  // The shortfall decides the day, but the arrival is still reported for the day board.
  assert.equal(half.late, true);

  // On an approved leave day the punch is not asked about at all.
  const onLeave = dayStatus({
    date: '2026-11-18',
    punch: punch('09:45', '13:00'),
    shift,
    leave: {
      status: 'APPROVED',
      leave_type: 'Casual',
      from_date: '2026-11-18',
      to_date: '2026-11-18',
    },
  });
  assert.equal(onLeave.status, 'LEAVE');
  assert.equal(onLeave.leave, 'Casual');
});

test('arriving inside the grace is not late, and the boundary minute itself is not late', () => {
  assert.equal(
    dayStatus({ date: '2026-11-18', punch: punch('09:29', '18:00'), shift }).status,
    'PRESENT',
  );
  // 09:40 is exactly start plus grace: still on time.
  const boundary = dayStatus({ date: '2026-11-18', punch: punch('09:40', '18:00'), shift });
  assert.equal(boundary.status, 'PRESENT');
  assert.equal(boundary.late, false);
  assert.equal(dayStatus({ date: '2026-11-18', punch: punch('09:41', '18:00'), shift }).late, true);
});

test('a day is ranked by what is most certain: holiday, then week-off, then leave, then the punch', () => {
  const leave = {
    status: 'APPROVED',
    leave_type: 'Casual',
    from_date: '2026-11-15',
    to_date: '2026-11-22',
  };
  const holiday = { holiday_date: '2026-11-18', name: 'Founders Day' };

  // A holiday outranks approved leave, so a rep does not spend leave on a day nobody worked.
  const onHoliday = dayStatus({ date: '2026-11-18', shift, holiday, leave });
  assert.equal(onHoliday.status, 'HOLIDAY');
  assert.equal(onHoliday.holiday, 'Founders Day');

  // But a holiday somebody actually worked is not a holiday they took. This used to read
  // HOLIDAY whatever the punch said, which is how a rep called in on Founders Day ended the
  // month with nothing to show for it — not an hour of pay and not a day owed back.
  const worked = dayStatus({
    date: '2026-11-18',
    punch: punch('09:00', '18:00'),
    shift,
    holiday,
    leave,
  });
  assert.equal(worked.status, 'WORKED_OFF_DAY');
  assert.equal(worked.holiday, 'Founders Day');
  assert.equal(worked.workedMinutes, 540);

  // 2026-11-15 is a Sunday, and this shift does not run on Sundays.
  assert.equal(weekdayOf('2026-11-15'), 'SUN');
  assert.equal(dayStatus({ date: '2026-11-15', shift, leave }).status, 'WEEK_OFF');

  // A weekday inside the same spell is leave.
  assert.equal(dayStatus({ date: '2026-11-16', shift, leave }).status, 'LEAVE');
});

test('short, missing and uncounted days', () => {
  // Under the hour floor: the day does not count at all.
  assert.equal(
    dayStatus({ date: '2026-11-18', punch: punch('09:00', '09:30'), shift }).status,
    'ABSENT',
  );
  // Started and never ended: nobody can judge it until it is corrected.
  const open = dayStatus({ date: '2026-11-18', punch: punch('09:45', null), shift });
  assert.equal(open.status, 'OPEN');
  assert.equal(open.late, true);
  // No punch at all on a working day.
  assert.equal(dayStatus({ date: '2026-11-18', shift }).status, 'ABSENT');
  // A work type that does not count as attendance records the day without crediting it.
  const personal = dayStatus({
    date: '2026-11-18',
    punch: { ...punch('09:00', '18:00'), counts_present: false },
    shift,
  });
  assert.equal(personal.status, 'ABSENT');
  assert.equal(personal.workedMinutes, 540);
});

test('without a shift nothing is guessed: no week-off, no lateness, no shortfall', () => {
  const noShift = dayStatus({ date: '2026-11-15', punch: punch('11:00', '12:00') });
  assert.equal(noShift.status, 'PRESENT');
  assert.equal(noShift.late, null, 'lateness cannot be known without a shift');
  assert.equal(noShift.workedMinutes, 60);
});

test('a shift running past midnight is read as a long day, not a negative one', () => {
  assert.equal(workedMinutes('22:00', '06:00'), 480);
  assert.equal(workedMinutes('09:00', '17:30'), 510);
  assert.equal(workedMinutes('09:00', null), null);
});

test('clock and date parsing refuse what they cannot read', () => {
  assert.equal(minutesOfDay('09:45'), 585);
  assert.equal(minutesOfDay('09:45:00'), 585, 'Postgres hands a time back with seconds');
  for (const bad of ['24:00', '09:60', 'half nine', '', null, undefined, 945])
    assert.equal(minutesOfDay(bad), null, `${bad} is not a clock time`);
  for (const bad of ['2026-13-01', 'yesterday', '', null]) assert.equal(weekdayOf(bad), null);
  assert.deepEqual(datesBetween('2026-11-18', '2026-11-16'), [], 'a backwards span is empty');
  assert.equal(datesBetween('2026-11-01', '2026-11-30').length, 30);
});

test('a spell of leave costs working days, which is what the register already charged', () => {
  // Friday to Monday with Sunday off. The register reads Sunday as a week off and never as
  // leave, so charging four days against the balance was the balance disagreeing with the
  // screen beside it about the same four dates.
  const fri = '2026-11-20',
    mon = '2026-11-23';
  assert.equal(leaveDays({ from: fri, to: mon, shift }), 3);

  // A holiday inside the spell is not leave either, for exactly the same reason.
  assert.equal(
    leaveDays({
      from: fri,
      to: mon,
      shift,
      holidays: [{ holiday_date: '2026-11-21', name: 'Founders Day' }],
    }),
    2,
  );

  // The register is the thing this has to agree with, so ask it: the days it calls LEAVE are
  // the days the balance charges. If one of them ever changes, this is the assertion that
  // notices, because it compares the two rather than restating either.
  const register = monthlyRegister({
    from: fri,
    to: mon,
    shift,
    holidays: [{ holiday_date: '2026-11-21', name: 'Founders Day' }],
    leaves: [
      {
        status: 'APPROVED',
        leave_type: 'Casual',
        from_date: fri,
        to_date: mon,
        paid: true,
        half_day: false,
      },
    ],
  });
  assert.equal(
    register.totals.LEAVE,
    leaveDays({
      from: fri,
      to: mon,
      shift,
      holidays: [{ holiday_date: '2026-11-21', name: 'Founders Day' }],
    }),
  );

  // Half a day is half a day whatever the calendar says.
  assert.equal(leaveDays({ from: fri, to: fri, halfDay: true, shift }), 0.5);
  // With no shift and no holiday list nothing is excluded: a company that has not said which
  // day it rests gets the plain count rather than a guess.
  assert.equal(leaveDays({ from: fri, to: mon }), 4);
  // A backwards or unreadable span costs nothing rather than throwing.
  for (const bad of [
    { from: mon, to: fri },
    { from: 'yesterday', to: mon },
  ])
    assert.equal(leaveDays({ ...bad, shift }), 0);
});

test('before a rep joined there is nothing to judge, and it is not an absence', () => {
  const joinedOn = '2026-11-18';
  const register = monthlyRegister({
    from: '2026-11-16', // Monday
    to: '2026-11-19',
    shift,
    joinedOn,
    // Both days the rep was actually employed for were worked, so nothing in this register is
    // an absence for any reason other than the joining date — which is the point being made.
    punches: [
      { work_date: '2026-11-18', start_time: '09:20', end_time: '18:00' },
      { work_date: '2026-11-19', start_time: '09:20', end_time: '18:00' },
    ],
  });

  // The two days before the joining date are not absences the rep has to explain.
  assert.deepEqual(
    register.rows.map((r) => r.status),
    ['NOT_ON_ROSTER', 'NOT_ON_ROSTER', 'PRESENT', 'PRESENT'],
  );
  assert.equal(register.totals.ABSENT, 0, 'a rep who had not been hired was never absent');
  assert.equal(register.totals.NOT_ON_ROSTER, 2);
  // And it earns nothing either: the day is outside the employment, not inside it unpaid.
  assert.equal(register.paidDays, 2);

  // A joining date nobody filled in means the rule is off, not that everybody joined today.
  const unset = monthlyRegister({ from: '2026-11-16', to: '2026-11-17', shift });
  assert.equal(unset.totals.NOT_ON_ROSTER, 0);
  assert.equal(unset.totals.ABSENT, 2);

  // The roster outranks everything, including a holiday and a week off — a date before the rep
  // was hired is not a holiday they were given.
  const early = dayStatus({
    date: '2026-11-22', // a Sunday, and a week off
    shift,
    joinedOn: '2026-11-23',
    holiday: { holiday_date: '2026-11-22', name: 'Founders Day' },
  });
  assert.equal(early.status, 'NOT_ON_ROSTER');

  // A punch before the joining date is bad master data. The day is not scored, but the work is
  // carried rather than swallowed, so whoever looks at it can see what is wrong.
  const stray = dayStatus({
    date: '2026-11-16',
    shift,
    joinedOn,
    punch: { work_date: '2026-11-16', start_time: '09:00', end_time: '17:00' },
  });
  assert.equal(stray.status, 'NOT_ON_ROSTER');
  assert.equal(stray.workedMinutes, 480);

  // Every status is still a key, so the payout file and the screens can render totals blind.
  assert.deepEqual(Object.keys(register.totals).sort(), [...DAY_STATUSES].sort());
});

test('the register counts the month and the days payroll owes', () => {
  const register = monthlyRegister({
    from: '2026-11-16', // Monday
    to: '2026-11-22', // Sunday
    shift,
    punches: [
      { work_date: '2026-11-16', start_time: '09:20', end_time: '18:00' }, // present
      { work_date: '2026-11-17', start_time: '09:45', end_time: '18:00' }, // late
      { work_date: '2026-11-18', start_time: '09:45', end_time: '13:00' }, // half day
      { work_date: '2026-11-19', start_time: '09:30', end_time: null }, // open
      // 2026-11-20 has no punch at all: absent
    ],
    holidays: [{ holiday_date: '2026-11-21', name: 'Founders Day' }],
  });

  assert.deepEqual(
    register.rows.map((r) => r.status),
    ['PRESENT', 'LATE', 'HALF_DAY', 'OPEN', 'ABSENT', 'HOLIDAY', 'WEEK_OFF'],
  );
  assert.equal(register.totals.PRESENT, 1);
  assert.equal(register.totals.ABSENT, 1);
  assert.deepEqual(register.open, ['2026-11-19']);
  // present 1 + late 1 + half 0.5 = 2.5; the open, absent, holiday and week-off days pay nothing.
  assert.equal(register.paidDays, 2.5);
  // Every status the engine can return is a key, so a caller can render the totals blind.
  assert.deepEqual(Object.keys(register.totals).sort(), [...DAY_STATUSES].sort());
});

test('a day that has not arrived is not a day anybody was absent from', () => {
  // The phone's "My month" asks for the whole month from the first day of it, so on the seventh
  // of December twenty-four of the days it asks about have not happened. They came back ABSENT,
  // and the screen printed "Absent 24" to the rep whose month it was. A manager typing a future
  // `to` on the register saw the same thing, and so did any payroll run asked for a span that
  // had not finished.
  const register = monthlyRegister({
    from: '2026-11-16', // Monday
    to: '2026-11-22', // Sunday
    shift,
    today: '2026-11-18',
    punches: [
      { work_date: '2026-11-16', start_time: '09:20', end_time: '18:00' }, // present
      // 2026-11-17 has no punch and is behind us: a real absence
      // 2026-11-18 is today and has no punch yet
    ],
    holidays: [{ holiday_date: '2026-11-21', name: 'Founders Day' }],
  });

  assert.deepEqual(
    register.rows.map((r) => r.status),
    // Today is still read live — that is the day board's whole job — and only the days after it
    // are held back. The holiday and the week off keep outranking the new status: a date already
    // known to be off work is better described as that than as a blank.
    ['PRESENT', 'ABSENT', 'ABSENT', 'TO_COME', 'TO_COME', 'HOLIDAY', 'WEEK_OFF'],
  );
  assert.equal(register.totals.TO_COME, 2);
  // One real absence, and today, which is not one yet but is not hidden either.
  assert.equal(register.totals.ABSENT, 2);
  // The amount does not move: an absence was worth nothing and so is a day still to come. This
  // fixes what the register says, not what payroll pays.
  assert.equal(register.paidDays, 1);
  assert.deepEqual(Object.keys(register.totals).sort(), [...DAY_STATUSES].sort());

  // Told nothing about today, the engine judges every day, which is what every caller that does
  // not know the company's timezone should get rather than a guess at it.
  const blind = monthlyRegister({
    from: '2026-11-16',
    to: '2026-11-22',
    shift,
    punches: [{ work_date: '2026-11-16', start_time: '09:20', end_time: '18:00' }],
    holidays: [{ holiday_date: '2026-11-21', name: 'Founders Day' }],
  });
  assert.equal(blind.totals.TO_COME, 0);
  assert.equal(blind.totals.ABSENT, 4);

  // Approved leave in the future is settled, not pending: the balance has already been charged
  // for it, so the register must not pretend the day is an open question.
  const booked = dayStatus({
    date: '2026-11-20',
    shift,
    today: '2026-11-18',
    leave: {
      status: 'APPROVED',
      leave_type: 'Casual',
      from_date: '2026-11-20',
      to_date: '2026-11-20',
      paid: true,
    },
  });
  assert.equal(booked.status, 'LEAVE');

  // A rep hired to start next month reads as not on the roster, not as a blank: the stronger of
  // the two statements about the day is the one worth printing.
  const hired = dayStatus({
    date: '2026-12-15',
    shift,
    today: '2026-11-18',
    joinedOn: '2027-01-01',
  });
  assert.equal(hired.status, 'NOT_ON_ROSTER');

  // A punch dated in the future is master data somebody has to look at. The punch wins, exactly
  // as it does before the joining date, so the work shows instead of being swallowed.
  const stray = dayStatus({
    date: '2026-11-20',
    shift,
    today: '2026-11-18',
    punch: { work_date: '2026-11-20', start_time: '09:00', end_time: '18:00' },
  });
  assert.equal(stray.status, 'PRESENT');

  // The boundary: today is judged, tomorrow is not.
  assert.equal(dayStatus({ date: '2026-11-18', shift, today: '2026-11-18' }).status, 'ABSENT');
  assert.equal(dayStatus({ date: '2026-11-19', shift, today: '2026-11-18' }).status, 'TO_COME');
});

test('paid leave is worth a day, unpaid leave is worth nothing, and half-day leave follows its type', () => {
  const spell = (from, to, paid, half = false) => ({
    status: 'APPROVED',
    leave_type: paid ? 'Casual' : 'Unpaid',
    from_date: from,
    to_date: to,
    paid,
    half_day: half,
  });

  const paid = monthlyRegister({
    from: '2026-11-16',
    to: '2026-11-17',
    shift,
    leaves: [spell('2026-11-16', '2026-11-17', true)],
  });
  assert.equal(paid.paidDays, 2);

  const unpaid = monthlyRegister({
    from: '2026-11-16',
    to: '2026-11-17',
    shift,
    leaves: [spell('2026-11-16', '2026-11-17', false)],
  });
  assert.equal(unpaid.totals.LEAVE, 2);
  assert.equal(unpaid.paidDays, 0, 'unpaid leave is still leave, but it pays nothing');

  const halfPaid = monthlyRegister({
    from: '2026-11-16',
    to: '2026-11-16',
    shift,
    leaves: [spell('2026-11-16', '2026-11-16', true, true)],
  });
  assert.equal(halfPaid.totals.HALF_DAY, 1);
  assert.equal(halfPaid.paidDays, 0.5);
});

// ---------------------------------------------------------------------------
// The two masters RCH-2 registers, and the permissions it adds.
// ---------------------------------------------------------------------------

test('the attendance masters are registered like every other Reach master', () => {
  for (const kind of ATTENDANCE_KINDS) {
    const def = MASTER_KINDS[kind];
    assert.ok(def, `${kind} is not registered`);
    assert.equal(def.module, 'Reach', kind);
    assert.equal(def.permission, 'reach.manage', kind);
    assert.equal(def.readPermission, 'reach.read', kind);
    assert.equal(def.deletePermission, 'reach.delete', kind);
    assert.equal(def.softDelete, true, kind);
    // Registering the kind is all it takes to get an import; the template has to be usable.
    assert.ok(IMPORT_KINDS[kind], `${kind} has no import`);
    assert.match(templateCsv(kind), /^code,/, kind);
  }
});

test('a shift reads back the way the register needs it, and refuses what it cannot judge', () => {
  const ok = validateMaster('shifts', {
    code: 'DAY',
    name: 'General shift',
    starts_at: '9:30',
    ends_at: '18:00',
    grace_minutes: '10',
    half_day_minutes: '240',
    min_minutes: '60',
    week_off: 'sun',
  });
  assert.deepEqual(ok.errors, []);
  // Written loosely, stored strictly: the engine compares these as text.
  assert.equal(ok.value.starts_at, '09:30');
  assert.equal(ok.value.week_off, 'SUN');
  assert.equal(MASTER_KINDS.shifts.key(ok.value), 'day');

  const bad = (over) =>
    validateMaster('shifts', {
      code: 'DAY',
      name: 'General shift',
      starts_at: '09:30',
      ends_at: '18:00',
      ...over,
    }).errors.map((e) => e.column);
  assert.deepEqual(bad({ starts_at: '25:00' }), ['starts_at'], 'there is no 25th hour');
  assert.deepEqual(bad({ starts_at: '09:60' }), ['starts_at'], 'there is no 60th minute');
  assert.deepEqual(bad({ week_off: 'FUNDAY' }), ['week_off']);
  // The same rule the table holds: counting cannot start after the half-day mark.
  assert.deepEqual(bad({ half_day_minutes: '120', min_minutes: '300' }), ['min_minutes']);
});

test('a shift may run past midnight, because night shifts exist', () => {
  const night = validateMaster('shifts', {
    code: 'NIGHT',
    name: 'Night shift',
    starts_at: '22:00',
    ends_at: '06:00',
  });
  assert.deepEqual(night.errors, [], 'an end before the start is a night shift, not an error');
  assert.equal(workedMinutes(night.value.starts_at, night.value.ends_at), 480);
});

test('the attendance permissions exist and rest only on permissions that exist', () => {
  const codes = new Set(permissions.map(([code]) => code));
  for (const code of ['reach.attend', 'reach.leave']) assert.ok(codes.has(code), code);
  for (const code of ['reach.attend', 'reach.leave'])
    for (const need of requiredPermissions[code] ?? [])
      assert.ok(codes.has(need), `${code} needs ${need}, which does not exist`);
  // Marking your own day is not a management right, so it must not drag one in: a rep with
  // reach.read would also get the day board, everyone else's register and the payroll export.
  assert.equal(requiredPermissions['reach.attend'], undefined);
  // Deciding someone else's leave means reading the module and reaching the queue, which
  // lives among the attendance screens.
  assert.deepEqual(requiredPermissions['reach.leave'], ['reach.read', 'reach.attend']);
});

test('a day off that was worked is paid, counted and owed back', () => {
  // 2026-11-15 and 2026-11-22 are Sundays, and this shift does not run on Sundays.
  const sunday = (start, end) => ({ work_date: '2026-11-15', start_time: start, end_time: end });

  const earned = dayStatus({ date: '2026-11-15', punch: sunday('10:00', '16:00'), shift });
  assert.equal(earned.status, 'WORKED_OFF_DAY');
  assert.equal(earned.workedMinutes, 360);

  // Only a closed punch earns it. A comp-off is a whole day back however long was worked, so
  // there is nothing to grant until somebody punches out — and a day still running is better
  // described by the status that says exactly that.
  assert.equal(
    dayStatus({ date: '2026-11-15', punch: sunday('10:00', null), shift }).status,
    'OPEN',
  );

  // A work type that does not count as attendance earns nothing, here as everywhere else.
  assert.equal(
    dayStatus({
      date: '2026-11-15',
      punch: { ...sunday('10:00', '16:00'), counts_present: false },
      shift,
    }).status,
    'WEEK_OFF',
  );

  // An untouched Sunday is still a week off, which is the whole point of giving the worked one
  // its own code rather than reading it as a present day.
  assert.equal(dayStatus({ date: '2026-11-15', shift }).status, 'WEEK_OFF');

  // And it is still not a working day, so a day before the rep joined outranks it.
  assert.equal(
    dayStatus({
      date: '2026-11-15',
      punch: sunday('10:00', '16:00'),
      shift,
      joinedOn: '2026-12-01',
    }).status,
    'NOT_ON_ROSTER',
  );

  // In a register: the Sunday is paid like any worked day, and the week-off count drops by one
  // rather than the present count rising, so nobody can read it as an ordinary Monday.
  const register = monthlyRegister({
    from: '2026-11-15',
    to: '2026-11-22',
    shift,
    punches: [sunday('10:00', '16:00')],
    today: '2026-11-30',
  });
  assert.equal(register.totals.WORKED_OFF_DAY, 1);
  assert.equal(register.totals.WEEK_OFF, 1);
  assert.equal(register.totals.PRESENT, 0);
  // This shift's only week off is Sunday, so Monday to Saturday with no punch are six
  // absences, and the two Sundays are the worked one and the plain one. Eight days in all.
  assert.equal(register.rows.length, 8);
  assert.equal(register.totals.ABSENT, 6);
  assert.equal(register.paidDays, 1);

  // Last, the status exists in the list the screens and the pills are built from. A status the
  // engine can return but the list does not hold is a day that prints its own code at a rep.
  assert.ok(DAY_STATUSES.includes('WORKED_OFF_DAY'));
});

test('AR-ATT1 chases a rep while the day can still be saved, not after it is lost', () => {
  // 09:30 start, 10 minutes of grace. An hour allowed puts the reminder at 10:40 — not at
  // 20:00, which is what measuring from the 18:00 shift end and waiting 120 minutes gave.
  assert.equal(notStartedAfter(shift, 60), 640);
  assert.equal(notStartedAfter(shift, 60), minutesOfDay('10:40'));
  assert.ok(notStartedAfter(shift, 60) < minutesOfDay(shift.ends_at));

  // The grace is the shift's own, so a shift that forgives more is chased later.
  assert.equal(notStartedAfter({ ...shift, grace_minutes: 30 }, 60), minutesOfDay('11:00'));
  // And a company that waits longer is still counted from the start.
  assert.equal(notStartedAfter(shift, 120), minutesOfDay('11:40'));

  // A shift with no usable start cannot be timed, and a reminder nobody can time would fire
  // against minute zero and chase every rep, every day.
  assert.equal(notStartedAfter({ starts_at: null }, 60), null);
  assert.equal(notStartedAfter(null, 60), null);
});
