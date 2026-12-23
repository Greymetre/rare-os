import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  availabilityMenu,
  availabilityDoor,
  opensAvailability,
} from '../apps/web/src/availability-menu.ts';
import { permissions } from '../packages/schema/permissions.mjs';

const all = permissions.map(([code]) => code);
const screensOf = (held) => availabilityMenu(held, []).groups;
const named = (held) => Object.fromEntries(screensOf(held).map(([group, , list]) => [group, list]));

// The fault this file exists for: a right that opens a screen must also open the module, or the
// screen sits behind a sidebar entry its holder never sees. The sidebar used to carry its own
// hand-written pair of rights; this proves the door and the screens cannot disagree again, for
// every permission the product has, not only the ones somebody remembered.
test('the module door opens for exactly the rights that put a screen in the menu', () => {
  for (const code of all)
    assert.equal(
      opensAvailability([code]),
      screensOf([code]).length > 0,
      `${code}: the door and the menu disagree`,
    );
  // Not vacuous: the door has to be shut for something.
  assert.equal(opensAvailability(['reach.visit']), false);
  assert.equal(opensAvailability([]), false);
});

test('an operator reaches My machine and nothing else', () => {
  const held = ['dashboard.read', 'sites.read', 'shopfloor.read', 'shopfloor.report'];
  assert.equal(opensAvailability(held), true);
  const groups = named(held);
  assert.deepEqual(Object.keys(groups), ['Shop floor']);
  assert.ok(groups['Shop floor'].includes('My machine'));
  // Posting people is the administrator's, and the planner's screens are not theirs at all.
  assert.equal(groups['Shop floor'].includes('Section postings'), false);
  assert.equal(JSON.stringify(groups).includes('Scheduler'), false);
});

test('a plant head reads the floor and cannot report on it', () => {
  const groups = named(['dashboard.read', 'sites.read', 'shopfloor.read']);
  assert.deepEqual(Object.keys(groups), ['Shop floor']);
  assert.equal(groups['Shop floor'].includes('My machine'), false);
  assert.ok(groups['Shop floor'].includes('Live floor'));
});

// A group drawn with nothing in it was a heading that opened no screen, because the shell makes a
// heading the button that opens the group's first screen.
test('a group with no screens is left out', () => {
  for (const [, , list] of screensOf(all)) assert.ok(list.length > 0);
  assert.deepEqual(
    screensOf(all).map(([group]) => group),
    ['Scheduling & Execution', 'Materials Planning', 'Shop floor', 'Masters & setup'],
  );
  assert.deepEqual(screensOf(['reach.visit']), []);
});

// The planner's own menu is what it was before the door was derived from it.
test('a planner still sees the two engines and the masters', () => {
  const groups = named(['planning.read', 'masters.read', 'orders.read', 'inventory.read']);
  assert.deepEqual(Object.keys(groups), [
    'Scheduling & Execution',
    'Materials Planning',
    'Masters & setup',
  ]);
  assert.ok(groups['Scheduling & Execution'].includes('Scheduler'));
  assert.ok(groups['Masters & setup'].includes('Readiness'));
});

// The catalogue's own masters arrive by name, in the group they belong to rather than all in one.
test('a master the catalogue names lands in its own group', () => {
  const kinds = [
    { kind: 'items', label: 'Items' },
    { kind: 'shopfloor_reasons', label: 'Shop floor reasons' },
  ];
  const groups = Object.fromEntries(
    availabilityMenu(['masters.read', 'shopfloor.read'], kinds).groups.map(([g, , list]) => [
      g,
      list,
    ]),
  );
  assert.ok(groups['Masters & setup'].includes('Items'));
  assert.ok(groups['Shop floor'].includes('Shop floor reasons'));
  assert.equal(groups['Masters & setup'].includes('Shop floor reasons'), false);
});

// The door is only worth deriving if the shell actually asks it. A second copy, written out by
// hand beside the module's name, is the exact shape of the fault: it stayed at two rights while
// the menu grew a whole group.
test('the shell asks for the door instead of naming rights of its own', () => {
  const shell = readFileSync(new URL('../apps/web/src/main.tsx', import.meta.url), 'utf8');
  const entry = shell.match(/\[\s*'Availability',[^\]]*\]/);
  assert.ok(entry, 'main.tsx no longer has an Availability entry in its sidebar');
  assert.match(entry[0], /availabilityDoor/);
  assert.doesNotMatch(entry[0], /\.read|\.report|\.manage/);
});

test('the door is a list of rights, written the way a route reads an alternative', () => {
  const door = availabilityDoor.split('|');
  assert.ok(door.includes('shopfloor.report'));
  assert.ok(door.includes('masters.read'));
  assert.ok(door.includes('planning.read'));
  // Every name in it is a real permission, not a screen name or a typo.
  for (const code of door) assert.ok(all.includes(code), `${code} is not a permission`);
  assert.equal(new Set(door).size, door.length, 'the door repeats a right');
});
