// "Use the original photo" mode: the photo's own pixels go into the design.
// No AI image model touches it. Allowed changes only: crop to the frame,
// brightness, a soft colour overlay at the bottom for legibility, the title
// text, and the brand logo (added afterwards by composeProtectedAssets).
import sharp from 'sharp';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
function wrap(text, maxChars, maxLines) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines = [];
  for (const w of words) {
    const last = lines.at(-1);
    if (last && (last + ' ' + w).length <= maxChars) lines[lines.length - 1] = last + ' ' + w;
    else lines.push(w);
  }
  if (lines.length > maxLines) { lines.length = maxLines; lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, '') + '…'; }
  return lines;
}
const hex = (c, fallback) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : fallback);

/**
 * @param {string|Buffer} source  the server's copy of the photo
 * @param {{story?:boolean,title?:string,brightness?:number,overlay?:string,textColor?:string}} opts
 * @returns {Promise<{buffer:Buffer,width:number,height:number,text_band:number}>}
 */
export async function composePhotoSlide(source, { story = false, title = '', brightness = 1, overlay = '#000000', textColor = '#ffffff' } = {}) {
  const width = 1080, height = story ? 1920 : 1080;
  let img = sharp(source, { limitInputPixels: 120e6 }).rotate().resize(width, height, { fit: 'cover', position: sharp.strategy.attention });
  if (brightness !== 1) img = img.modulate({ brightness: Math.min(1.3, Math.max(0.6, brightness)) });
  const base = await img.flatten({ background: '#ffffff' }).toBuffer();
  const lines = wrap(title, story ? 22 : 24, 3);
  if (!lines.length) return { buffer: await sharp(base).png().toBuffer(), width, height, text_band: 0 };
  const size = story ? 76 : 64, lead = Math.round(size * 1.18);
  const band = Math.round(lines.length * lead + size * 2.6);
  const top = height - band;
  const textTop = height - Math.round(size * 1.3) - (lines.length - 1) * lead;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${hex(overlay, '#000000')}" stop-opacity="0"/><stop offset="1" stop-color="${hex(overlay, '#000000')}" stop-opacity="0.72"/></linearGradient></defs>
    <rect x="0" y="${top}" width="${width}" height="${band}" fill="url(#g)"/>
    ${lines.map((l, i) => `<text x="72" y="${textTop + i * lead}" font-family="Inter, 'DejaVu Sans', Arial, sans-serif" font-weight="800" font-size="${size}" fill="${hex(textColor, '#ffffff')}">${esc(l)}</text>`).join('')}
  </svg>`;
  const buffer = await sharp(base).composite([{ input: Buffer.from(svg), top: 0, left: 0 }]).png().toBuffer();
  return { buffer, width, height, text_band: band };
}
