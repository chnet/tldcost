import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixture, fixturePath } from './helpers.js';

// The fixture helper serves request paths of the test servers (CodeQL js/path-injection): a name
// that resolves outside fixtures/ must throw, even when the target exists and is valid JSON.
// Each case below fails without the guard in fixturePath (the targets exist or the path is
// returned as is); the plain fixture read is checked first in the same case.
describe('fixture helper', () => {
  it('reads below fixtures/ and refuses ../ out of it (to packages/mcp/package.json)', () => {
    expect(fixturePath('tlds.json')).toBe(join(import.meta.dirname, 'fixtures', 'tlds.json'));
    expect(fixture('tlds.json')).toBeTypeOf('object');
    expect(() => fixture('../../package.json')).toThrow(/outside fixtures/);
    expect(() => fixturePath('../../package.json')).toThrow(/outside fixtures/);
  });

  it('refuses ../ inside a subfolder that leaves fixtures/', () => {
    expect(() => fixture('offers/../../../package.json')).toThrow(/outside fixtures/);
  });

  it('refuses the fixtures/ folder itself and a sibling with the same prefix', () => {
    expect(() => fixturePath('.')).toThrow(/outside fixtures/);
    expect(() => fixturePath('../fixtures-other/x.json')).toThrow(/outside fixtures/);
  });
});
