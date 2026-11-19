// Compiles the backend entry point with esbuild, so a syntax error or a broken relative import fails the test run
// before `forge deploy` would, and checks the manifest wiring (handlers, actions, queues, entity property).
import { describe, it, expect } from 'vitest';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { issueProperty } from '../src/core/settings.js';

const manifest = parse(readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8'));

describe('build', () => {
  it('backend entry compiles and exports every manifest handler', async () => {
    const r = await build({ entryPoints: ['src/index.js'], bundle: true, write: false, platform: 'node', format: 'esm', external: ['@forge/*'], logLevel: 'silent', metafile: true });
    expect(r.errors).toEqual([]);
    const exportsList = Object.values(r.metafile.outputs)[0].exports;
    for (const f of manifest.modules.function) expect(exportsList).toContain(f.handler.split('.')[1]);
  });
  it('every action referenced by the agent and the MCP server exists', () => {
    const actions = new Set(manifest.modules.action.map((a) => a.key));
    for (const a of manifest.modules['rovo:agent'][0].actions) expect(actions.has(a)).toBe(true);
    for (const t of manifest.modules['rovo:mcp'][0].tools) expect(actions.has(t)).toBe(true);
  });
  it('every module points to a declared function', () => {
    const fns = new Set(manifest.modules.function.map((f) => f.key));
    for (const kind of ['consumer', 'scheduledTrigger', 'webtrigger', 'action']) for (const m of manifest.modules[kind] || []) expect(fns.has(m.function)).toBe(true);
  });
  it('the escalation queue used in code has a consumer', () => {
    const src = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    const key = src.match(/new Queue\(\{ key: '([^']+)' \}\)/)[1];
    expect(manifest.modules.consumer.map((c) => c.queue)).toContain(key);
  });
  it('the indexed entity property paths exist in the property value', () => {
    const ep = manifest.modules['jira:entityProperty'][0];
    expect(ep.propertyKey).toBe('pullcord');
    const sample = issueProperty({ id: 'a', stationId: 's', lineId: 'l', causeId: 'c', state: 'open', level: 0, openedAt: 'x', ackedAt: null, resolvedAt: null, minutes: null });
    for (const v of ep.values) expect(Object.keys(sample)).toContain(v.path);
  });
});
