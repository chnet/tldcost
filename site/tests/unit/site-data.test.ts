// src/lib/site-data.ts, the build-time data loader of the pages and API endpoints: the data dir is
// ../data relative to site/ unless TLDCOST_DATA_DIR names another one (the e2e fixture builds), each
// result is loaded once per build, and recordSchema reads ../schema. The module caches, so every
// case imports a fresh copy.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadData, loadHistories } from '@tldcost/core/load';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SCHEMA_NAMES } from '../../src/lib/api';

const fresh = async () => {
  vi.resetModules();
  return import('../../src/lib/site-data');
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('site-data', () => {
  it('reads ../data by default', async () => {
    vi.stubEnv('TLDCOST_DATA_DIR', undefined);
    const { siteData } = await fresh();
    expect(siteData()).toEqual(loadData(resolve(process.cwd(), '../data')));
  });

  it('reads TLDCOST_DATA_DIR relative to site/ and loads it only once', async () => {
    vi.stubEnv('TLDCOST_DATA_DIR', 'tests/fixtures/data');
    const { siteData, siteHistory } = await fresh();
    const fixtures = resolve(process.cwd(), 'tests/fixtures/data');
    const data = siteData();
    expect(data).toEqual(loadData(fixtures));
    expect(data).not.toEqual(loadData(resolve(process.cwd(), '../data')));
    const history = siteHistory();
    expect(history).toEqual(loadHistories(fixtures));
    // a changed variable after the first call does not reload: one data set per build
    vi.stubEnv('TLDCOST_DATA_DIR', '../data');
    expect(siteData()).toBe(data);
    expect(siteHistory()).toBe(history);
  });

  it('reads the JSON schemas from ../schema', async () => {
    const { recordSchema } = await fresh();
    for (const name of SCHEMA_NAMES) {
      expect(recordSchema(name)).toEqual(
        JSON.parse(
          readFileSync(resolve(process.cwd(), '../schema', `${name}.schema.json`), 'utf8'),
        ),
      );
    }
  });
});
