// In-process fake of the HRD Sanctum API for tests and demos (META_MOCK=1).
import express from 'express';
import crypto from 'node:crypto';

const PEOPLE = [
  { id: 101, username: 'dewi.dd', email: 'dewi@hrgroup.id', name: 'Dewi Pratiwi', role: 'employee', active: true, branch: { id: 1, name: 'Daily Dose Kemang', code: 'DD-KMG' } },
  { id: 102, username: 'raka.padel', email: 'raka@hrgroup.id', name: 'Raka Saputra', role: 'manager', active: true, branch: { id: 2, name: 'Padel Senayan', code: 'PDL-SNY' } },
  { id: 103, username: 'old.staff', email: 'old@hrgroup.id', name: 'Old Staff', role: 'employee', active: false, branch: null },
  { id: 104, username: 'calon', email: 'calon@hrgroup.id', name: 'Calon Karyawan', role: 'candidate', active: true, branch: null },
];
const PASSWORD = 'hrd-password';
export const mockHrdTokens = new Map();

export function hrdMockRouter() {
  const r = express.Router();
  r.use(express.json());
  r.post('/api/v1/auth/login', (req, res) => {
    const { login, password, device_name } = req.body || {};
    if (!login || !password || !device_name) return res.status(422).json({ message: 'validation' });
    const p = PEOPLE.find((x) => x.username === login || x.email === String(login).toLowerCase());
    if (!p || password !== PASSWORD) return res.status(422).json({ message: 'Username atau password salah.' });
    if (!p.active) return res.status(403).json({ message: 'Akun tidak aktif.' });
    const token = `${p.id}|${crypto.randomBytes(12).toString('hex')}`;
    mockHrdTokens.set(token, p.id);
    res.json({ success: true, data: { token, token_type: 'Bearer', user: p } });
  });
  const who = (req) => mockHrdTokens.get(String(req.headers.authorization || '').replace(/^Bearer /, ''));
  r.get('/api/v1/auth/me', (req, res) => { const pid = who(req); if (!pid) return res.status(401).json({ message: 'Unauthenticated.' }); res.json({ data: { user: PEOPLE.find((x) => x.id === pid) } }); });
  r.post('/api/v1/auth/logout', (req, res) => { mockHrdTokens.delete(String(req.headers.authorization || '').replace(/^Bearer /, '')); res.json({ success: true }); });
  return r;
}
