import { describe, expect, it } from 'vitest';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { bodyDigest, spendJti, verifyBrighamAssertion } from '../src/lib/auth/brigham-assertion';

/** Brigham → Projects assertions: only a request Brigham signed, for Projects, for THIS request, once. */
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const PATH = '/api/brigham/tasks';
const req = { method: 'POST', path: PATH, body: '{"scope":"mine"}' };

async function sign(o: { aud?: string; body?: string; path?: string; ttl?: number; key?: typeof privateKey; act?: object } = {}) {
  const iat = Math.floor(Date.now() / 1000);
  return new SignJWT({ htm: 'POST', htu: o.path ?? PATH, bdy: bodyDigest(o.body ?? req.body), act: o.act ?? { sub: 'shell-tim', email: 'Tim@SEO.co' } })
    .setProtectedHeader({ alg: 'EdDSA', typ: 'erp-service+jwt' }).setIssuer('https://app.erp.io/brigham')
    .setAudience(o.aud ?? 'pm').setSubject('org-1').setJti(randomUUID()).setIssuedAt(iat).setExpirationTime(iat + (o.ttl ?? 60))
    .sign(o.key ?? privateKey);
}

describe('Brigham assertion (aud=pm)', () => {
  it('accepts a correct one and lower-cases the person', async () => {
    const v = await verifyBrighamAssertion(await sign(), req, publicKey);
    expect(v).toMatchObject({ shellOrgId: 'org-1', actor: { shellUserId: 'shell-tim', email: 'tim@seo.co' } });
  });
  it.each([
    ['minted for another module', { aud: 'crm' }],
    ['a different body', { body: '{"scope":"team"}' }],
    ['a different endpoint', { path: '/api/brigham/other' }],
    ['a lifetime over 120s', { ttl: 600 }],
    ['the wrong key', { key: other.privateKey }],
    ['no acting person', { act: {} }],
  ])('refuses %s', async (_name, o) => {
    await expect(verifyBrighamAssertion(await sign(o as never), req, publicKey)).rejects.toThrow();
  });
  it('spends each jti once', () => {
    const exp = new Date(Date.now() + 60_000);
    expect(spendJti('j-1', exp)).toBe(true);
    expect(spendJti('j-1', exp)).toBe(false);
  });
});
