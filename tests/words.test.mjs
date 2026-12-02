// RCH-11: the words a rep reads.
//
// These tests are not about translation quality, which no test can judge. They are about the two
// ways a half-built language feature fails a rep in a market: a key shown instead of a word, and
// a screen that is silently still in English while the app claims to be in Hindi.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  LANGUAGES,
  LANGUAGE_NAMES,
  WORDS,
  isLanguage,
  missingIn,
  say,
} from '../packages/engines/words.mjs';
import { SKIP_LABELS, SKIP_REASONS, skipLabel } from '../packages/engines/visit.mjs';
import { STATE_LABELS, STOCK_STATES, stateLabel } from '../packages/engines/stock.mjs';
import { ALERT_KINDS, alertsFrom } from '../packages/engines/alerts.mjs';

test('RCH-11 every language is named in its own script, and nothing else is a language', () => {
  for (const lang of LANGUAGES) assert.ok(LANGUAGE_NAMES[lang], `${lang} has no name`);
  assert.equal(LANGUAGE_NAMES.hi, 'हिन्दी');
  assert.ok(isLanguage('hi'));
  assert.equal(isLanguage('fr'), false);
  assert.equal(isLanguage(undefined), false);
});

test('RCH-11 every entry has English, because English is the fallback', () => {
  // A missing Hindi word falls back to English. A missing English word falls back to nothing,
  // which is a blank button.
  for (const [key, entry] of Object.entries(WORDS))
    assert.ok(entry.en && entry.en.trim(), `${key} has no English`);
});

test('RCH-11 a word with no translation reads in English, never as its key', () => {
  // `figure.adherence` is company terminology and deliberately English-only.
  assert.equal(say('figure.adherence', 'hi'), 'plan adherence');
  assert.equal(say('skip.CLOSED', 'hi'), 'दुकान बंद थी');
  assert.equal(say('skip.CLOSED', 'en'), 'Shop closed');
  // An unknown key returns itself, which is a bug a rep can report rather than a blank space
  // nobody can.
  assert.equal(say('nothing.here', 'hi'), 'nothing.here');
  // An unknown language is English, not empty.
  assert.equal(say('skip.CLOSED', 'fr'), 'Shop closed');
});

test('RCH-11 what is still untranslated is reported, and only house terms are left', () => {
  const hindi = missingIn('hi');
  // Anything genuinely missing is a gap. Company terminology is a decision, and is counted apart
  // so that the two are never confused in a report.
  assert.deepEqual(
    hindi.missing,
    [],
    `these keys have no Hindi and are not house terminology: ${hindi.missing.join(', ')}`,
  );
  assert.deepEqual(hindi.house.slice().sort(), ['figure.adherence', 'figure.strike']);
  // English is never missing from itself.
  assert.deepEqual(missingIn('en'), { missing: [], house: [] });
});

test('RCH-11 the engines read the one catalogue rather than keeping their own copies', () => {
  // This is the whole point of the module. If an engine ever grows a second copy of a word, the
  // English a manager reads and the Hindi a rep reads start drifting apart one reword at a time.
  for (const reason of SKIP_REASONS) {
    assert.equal(SKIP_LABELS[reason], say(`skip.${reason}`));
    assert.equal(skipLabel(reason, 'hi'), say(`skip.${reason}`, 'hi'));
    assert.notEqual(skipLabel(reason, 'hi'), reason, `${reason} shows its own code in Hindi`);
  }
  for (const state of STOCK_STATES) {
    assert.equal(STATE_LABELS[state], say(`stock.${state}`));
    assert.equal(stateLabel(state, 'hi'), say(`stock.${state}`, 'hi'));
  }
});

test('RCH-11 every alert this app can raise has a word in every language', () => {
  // An alert is the one thing a rep reads under pressure. A key on that screen is unforgivable.
  for (const code of Object.keys(ALERT_KINDS))
    for (const lang of LANGUAGES) {
      const said = say(`alert.${code}`, lang);
      assert.notEqual(said, `alert.${code}`, `${code} has no entry at all`);
      assert.ok(said.length > 4, `${code} in ${lang} is too short to be a sentence`);
    }
});

test('RCH-11 the inbox comes back in the language it was asked for', () => {
  const day = {
    date: '2026-12-01',
    day: null,
    stops: [{ customer_id: 'a', latitude: 28.9, longitude: 76.6 }],
    open_visits: [],
    outstanding: { a: 0 },
    plan: { month: '2026-12', status: 'APPROVED' },
  };
  const english = alertsFrom({ day });
  const hindi = alertsFrom({ day, lang: 'hi' });
  assert.equal(english[0].code, 'DAY_NOT_STARTED');
  assert.equal(hindi[0].code, 'DAY_NOT_STARTED');
  assert.equal(english[0].title, 'Your day has not been started');
  assert.equal(hindi[0].title, 'आपका दिन शुरू नहीं हुआ है');
  // The severity is worded too, because "DECIDE" is not a word a rep reads.
  assert.equal(english[0].severity_words, 'Do this now');
  assert.equal(hindi[0].severity_words, 'यह अभी करें');
});

test('RCH-11 no word in the catalogue is unreachable', () => {
  // A key nobody asks for is a translation somebody paid for and nobody reads. These are the
  // prefixes the app actually looks up; anything outside them is dead weight.
  const prefixes = [
    'stock.',
    'skip.',
    'do.',
    'busy.',
    'field.',
    'screen.',
    'alert.',
    'severity.',
    'figure.',
  ];
  for (const key of Object.keys(WORDS))
    assert.ok(
      prefixes.some((p) => key.startsWith(p)),
      `${key} is in no group the app reads`,
    );
});

test('RCH-11 no screen hard-codes a label or a title the catalogue should own', () => {
  // The guard that keeps the translation from rotting. Every button, every field label and
  // every screen title a rep reads goes through `words()`; a literal here is a word that will
  // stay English for ever while everything around it is Hindi, and nobody notices until a rep
  // does. Explanatory prose is deliberately **not** covered — `words.mjs` says why.
  const screens = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.tsx')) screens.push(path);
    }
  };
  walk('apps/mobile/app');
  assert.ok(screens.length > 10, 'the screens should have been found');

  const offenders = [];
  for (const path of screens) {
    const source = readFileSync(path, 'utf8');
    for (const [, text] of source.matchAll(/\blabel="([A-Z][^"]*)"/g))
      offenders.push(`${path}: label="${text}"`);
    for (const [, text] of source.matchAll(/\btitle: '([A-Z][^']*)'/g))
      offenders.push(`${path}: title: '${text}'`);
  }
  assert.deepEqual(
    offenders,
    [],
    'these read in English even when the app is set to Hindi:\n  ' + offenders.join('\n  '),
  );
});

test('RCH-11 the sizes of the catalogue are stated, so a drop is visible', () => {
  // Not a number for its own sake: this file is edited by hand, and a merge that loses half of
  // it would otherwise pass every other test here.
  const keys = Object.keys(WORDS);
  assert.ok(keys.length >= 100, `the catalogue has shrunk to ${keys.length} words`);
  const groups = {};
  for (const key of keys) groups[key.split('.')[0]] = (groups[key.split('.')[0]] ?? 0) + 1;
  for (const group of ['do', 'busy', 'field', 'screen', 'alert', 'skip', 'stock'])
    assert.ok(groups[group] > 0, `the ${group} group is empty`);
});
