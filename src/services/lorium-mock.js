// In-process fake of LRMagent's /v1/chat/completions for tests (META_MOCK=1).
import express from 'express';

export const loriumMock = { last: null, calls: 0 };
export function loriumMockRouter() {
  const r = express.Router();
  r.use(express.json({ limit: '1mb' }));
  r.post('/v1/chat/completions', (req, res) => {
    if (!/^Bearer \S{16,}$/.test(String(req.headers.authorization || ''))) return res.status(401).json({ error: { message: 'Invalid API token' } });
    loriumMock.calls++;
    loriumMock.last = req.body;
    const prompt = String(req.body?.messages?.at(-1)?.content || '');
    if (/single word OK/.test(prompt)) return res.json({ choices: [{ message: { role: 'assistant', content: 'OK' } }] });
    const price = prompt.match(/Rp ?[\d.]+[^\n]*/)?.[0];
    const content = price ? `Halo Kak! Untuk itu ${price}. Mau kami bantu booking?` : 'Halo Kak! Terima kasih sudah menghubungi kami, tim kami akan segera konfirmasi ya.';
    res.json({ id: 'chatcmpl-mock', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] });
  });
  return r;
}
