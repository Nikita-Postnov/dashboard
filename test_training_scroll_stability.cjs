const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const source = fs.readFileSync('miniapp_workspace.js', 'utf8');

test('training refresh does not force window scroll position', () => {
  assert.match(
    source,
    /!\['checks','checks2'\]\.includes\(tab\) && !userNavigated && Math\.abs\(window\.scrollY-y\)>1/
  );
});

test('other tabs retain passive layout correction', () => {
  assert.match(
    source,
    /window\.scrollTo\(0,y\)/
  );
});
