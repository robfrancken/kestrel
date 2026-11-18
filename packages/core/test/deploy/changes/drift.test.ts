import { brand } from '@suite/brand';
import { describe, expect, it } from 'vitest';

import { driftOf } from '#core/applets/deploy/changes/drift';
import { stampHeader } from '#core/applets/deploy/changes/header';

// Deploy Phase 2 plan §3.2: the five drift states of a file at a managed path.

const PATH = `/etc/nginx/sites-available/${brand.executableName}-var-www-shop.conf`;
const BODY = 'server {\n    listen 80;\n}\n';
const live = stampHeader(PATH, BODY, { project: 'Shop', environmentKey: 'staging' });

describe('driftOf', () => {
  it('is none when the header matches and the body is what the project file renders', () => {
    expect(driftOf(live, BODY)).toBe('none');
    // With no Project to render it (a Server-level read), a matching header is all there is to check.
    expect(driftOf(live)).toBe('none');
  });

  it('is handEdited when the live body no longer matches its header', () => {
    const edited = live.replace('listen 80', 'listen 8080');
    expect(driftOf(edited, BODY)).toBe('handEdited');
    expect(driftOf(edited)).toBe('handEdited');
    // Even when the edit happens to be what the project file now renders: the header says someone changed it.
    expect(driftOf(edited, BODY.replace('listen 80', 'listen 8080'))).toBe('handEdited');
  });

  it('is outOfDate when the header matches but the project file renders something else, or nothing', () => {
    expect(driftOf(live, BODY.replace('80', '81'))).toBe('outOfDate');
    expect(driftOf(live, null)).toBe('outOfDate');
  });

  it('is missing when the project file expects a file the Server doesn’t have', () => {
    expect(driftOf(null, BODY)).toBe('missing');
  });

  it('is foreign for a file at a managed path with no header', () => {
    expect(driftOf(BODY, BODY)).toBe('foreign');
    expect(driftOf(BODY)).toBe('foreign');
    expect(driftOf(BODY, null)).toBe('foreign');
  });

  it('is none for an absent file nothing expects', () => {
    expect(driftOf(null, null)).toBe('none');
    expect(driftOf(null)).toBe('none');
  });
});
