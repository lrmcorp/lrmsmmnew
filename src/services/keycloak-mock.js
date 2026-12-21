// Test double for the HR Group Keycloak realm (akun.hrgroup.id/realms/hrgroup).
// The authorize step signs in the person named by ?login_hint= at once.
import crypto from 'node:crypto';
import express from 'express';
import { config } from '../config.js';

const PEOPLE = {
  'dewi.dd': { sub: 'kc-dewi', email: 'dewi@hrgroup.id', email_verified: true, name: 'Dewi Pratiwi', hrd_user_id: 101, primary_unit: 'Daily Dose Kemang', primary_brand: 'DD', brand_codes: ['DD'], brand_names: ['Daily Dose'] },
  'lim.staff': { sub: 'kc-lim', email: 'lim.staff@hrgroup.id', email_verified: true, name: 'Lia Mahendra', hrd_user_id: 201, primary_unit: 'Limitless BSD', primary_brand: 'Limitless', brand_names: ['Limitless'] },
  'boss.hq': { sub: 'kc-boss', email: 'boss@hrgroup.id', email_verified: true, name: 'Head Office', hrd_user_id: 301, resource_access: { lrmsmm: { roles: ['owner'] } } },
  'super.admin': { sub: 'kc-super', email: 'superadmin@hrgroup.id', email_verified: true, name: 'Super Admin', all_brands: true, brand_names: ['Daily Dose', 'Limitless', 'Sunrise Padel'] },
  'old.staff': { sub: 'kc-old', email: 'old@hrgroup.id', email_verified: true, name: 'Old Staff', hrd_user_id: 103, active: false },
};
export const keycloakMock = { people: PEOPLE, codes: new Map(), lastToken: null, issuer: () => `${config.publicUrl}/__mock/keycloak/realms/hrgroup`, aud: 'lrmsmm' };

const jwt = (payload) => [{ alg: 'RS256', typ: 'JWT' }, payload].map((p) => Buffer.from(JSON.stringify(p)).toString('base64url')).join('.') + '.sig';

export function keycloakMockRouter() {
  const r = express.Router();
  const base = '/realms/hrgroup';
  r.get(`${base}/.well-known/openid-configuration`, (_req, res) => {
    const iss = keycloakMock.issuer();
    res.json({ issuer: iss, authorization_endpoint: `${iss}/protocol/openid-connect/auth`, token_endpoint: `${iss}/protocol/openid-connect/token`,
      userinfo_endpoint: `${iss}/protocol/openid-connect/userinfo`, end_session_endpoint: `${iss}/protocol/openid-connect/logout`, claims_supported: ['sub', 'email', 'name', 'hrd_user_id', 'branch', 'unit'] });
  });
  r.get(`${base}/protocol/openid-connect/logout`, (req, res) => {
    keycloakMock.lastLogout = { client_id: req.query.client_id, id_token_hint: req.query.id_token_hint || null, post_logout_redirect_uri: req.query.post_logout_redirect_uri };
    res.redirect(String(req.query.post_logout_redirect_uri || '/'));
  });
  r.get(`${base}/protocol/openid-connect/auth`, (req, res) => {
    const who = PEOPLE[req.query.login_hint];
    const back = new URL(String(req.query.redirect_uri));
    if (!who) { back.searchParams.set('error', 'access_denied'); back.searchParams.set('state', req.query.state); return res.redirect(back.toString()); }
    const code = crypto.randomBytes(12).toString('hex');
    keycloakMock.codes.set(code, { who, nonce: req.query.nonce, challenge: req.query.code_challenge, redirect: req.query.redirect_uri, client: req.query.client_id });
    back.searchParams.set('code', code); back.searchParams.set('state', req.query.state);
    res.redirect(back.toString());
  });
  r.post(`${base}/protocol/openid-connect/token`, express.urlencoded({ extended: false }), (req, res) => {
    const c = keycloakMock.codes.get(req.body.code);
    keycloakMock.codes.delete(req.body.code);
    const pkce = c && crypto.createHash('sha256').update(String(req.body.code_verifier || '')).digest('base64url') === c.challenge;
    if (!c || !pkce || req.body.client_secret !== 'mock-keycloak-secret' || req.body.redirect_uri !== c.redirect) return res.status(400).json({ error: 'invalid_grant' });
    const now = Math.floor(Date.now() / 1000);
    const access = crypto.randomBytes(16).toString('hex');
    keycloakMock.lastToken = { access, who: c.who };
    res.json({ access_token: access, token_type: 'Bearer', id_token: jwt({ iss: keycloakMock.issuer(), aud: keycloakMock.aud, sub: c.who.sub, exp: now + 300, iat: now, nonce: c.nonce, email: c.who.email }) });
  });
  r.get(`${base}/protocol/openid-connect/userinfo`, (req, res) => {
    const t = keycloakMock.lastToken;
    if (!t || req.get('authorization') !== `Bearer ${t.access}`) return res.status(401).json({ error: 'invalid_token' });
    res.json(t.who);
  });
  return r;
}
