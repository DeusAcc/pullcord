// Production deploy without the dev probe: the webtrigger alone makes the app ineligible for "Runs on Atlassian"
// (egress), so it ships only to development. Strips it from manifest.yml, deploys production, restores the file.
// Usage: FORGE_EMAIL=… FORGE_API_TOKEN=… node scripts/release.cjs [--approve MAJOR_VERSION_RULE]  (extra args go to deploy)
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const YAML = require('yaml');

const file = path.join(__dirname, '..', 'manifest.yml');
const original = fs.readFileSync(file, 'utf8');
const doc = YAML.parseDocument(original);
doc.deleteIn(['modules', 'webtrigger']);
const fns = doc.getIn(['modules', 'function']);
fns.items = fns.items.filter((f) => f.get('key') !== 'dev-probe');
const run = (cmd) => execSync(cmd, { stdio: 'inherit', cwd: path.join(__dirname, '..') });
try {
  fs.writeFileSync(file, doc.toString());
  run('npm run build');
  run(['npx forge deploy -e production --non-interactive', ...process.argv.slice(2)].join(' '));
  run('npx forge eligibility -e production');
} finally {
  fs.writeFileSync(file, original);
}
