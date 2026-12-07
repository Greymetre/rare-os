#!/usr/bin/env node
// The browser specs' own type gate.
//
// `npm run typecheck` runs per workspace, and `tests/` is not in a workspace: it has no
// tsconfig, no build and no owner. So nothing checked the browser specs until Playwright's own
// transform read them — which happens *inside* the regression run, after the disposable stack is
// built and started. A duplicate `const` in a spec therefore cost a full stack build and twenty
// minutes before it said one word, and it said it as a plain SyntaxError with no file list.
//
// This closes that gap where it costs seconds instead. It is the same class of check the suite
// would eventually do, pulled to the front.
//
// Two notes on what it deliberately does *not* do.
//
// `strict` is off. The specs are full of `any` — a response body is read as JSON and asserted
// on, which is the honest shape of an API test — and turning strict on would print hundreds of
// implicit-any complaints that nobody would read, and a gate nobody reads is worse than no gate.
// What is left still catches redeclarations, wrong argument counts, misspelt members and
// arguments quietly dropped on the floor.
//
// It does not run Playwright. `playwright.config.ts` refuses to load without a disposable stack
// marker, which is a guard worth keeping: it is what stops a spec being run against real data.
// So the specs are read with the TypeScript compiler directly instead.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import ts from 'typescript';

const DIR = 'tests';

const files = fs
  .readdirSync(DIR)
  .filter((name) => name.endsWith('.ts'))
  .map((name) => path.join(DIR, name))
  .sort();

if (!files.length) {
  console.error(
    `No specs found in ${DIR}/. That is itself a failure — the gate has nothing to read.`,
  );
  process.exit(1);
}

const program = ts.createProgram(files, {
  noEmit: true,
  // The specs import Playwright, whose own types are not ours to police.
  skipLibCheck: true,
  strict: false,
  allowJs: true,
  esModuleInterop: true,
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
});

const wanted = new Set(files.map((file) => path.resolve(file)));
const found = [];
for (const source of program.getSourceFiles()) {
  if (!wanted.has(path.resolve(source.fileName))) continue;
  for (const diagnostic of [
    ...program.getSyntacticDiagnostics(source),
    ...program.getSemanticDiagnostics(source),
  ]) {
    const at =
      diagnostic.start === undefined
        ? ''
        : (() => {
            const { line, character } = source.getLineAndCharacterOfPosition(diagnostic.start);
            return `:${line + 1}:${character + 1}`;
          })();
    found.push(
      `${path.relative(process.cwd(), source.fileName)}${at}  TS${diagnostic.code}  ` +
        ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '),
    );
  }
}

if (!found.length) {
  console.log(`Browser specs: ${files.length} files, no type errors.`);
  process.exit(0);
}

console.error(`Browser specs: ${found.length} error(s) in ${files.length} files.`);
for (const line of found) console.error('  ' + line);
console.error(
  '\nFix these before running the regression. Playwright would reject the same code, but only ' +
    'after the disposable stack has been built and started.',
);
process.exit(1);
