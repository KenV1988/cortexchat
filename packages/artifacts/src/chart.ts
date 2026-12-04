import sharp from 'sharp';
import { ArtifactError, type ChartSpec } from './spec.js';
import { xmlEscape } from './xml.js';

/**
 * Charts are drawn by the application as plain SVG: same input, same
 * output, no scripts, no fonts or images fetched from anywhere.
 */

export const CHART_COLORS = ['#2563eb', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#06b6d4', '#84cc16', '#ec4899'] as const;
const FONT = 'font-family="Helvetica, Arial, sans-serif"';

function round(n: number): string {
  return (Math.round(n * 100) / 100).toString();
}

/** Axis ticks at "nice" values covering [min, max]. */
export function niceTicks(min: number, max: number, target = 5): number[] {
  if (min === max) {
    if (min === 0) max = 1;
    else if (min > 0) min = 0;
    else max = 0;
  }
  const span = max - min;
  const raw = span / target;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => span / s <= target + 1) ?? 10 * magnitude;
  const start = Math.floor(min / step) * step;
  const ticks: number[] = [];
  for (let v = start, i = 0; i < 40; v = start + ++i * step) {
    ticks.push(Number(v.toPrecision(12)));
    if (v >= max) break;
  }
  return ticks;
}

function formatTick(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${round(n / 1_000_000)}M`;
  if (abs >= 10_000) return `${round(n / 1000)}k`;
  return round(n);
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export function renderChartSvg(chart: ChartSpec, size: { width?: number; height?: number } = {}): string {
  const W = size.width ?? 800;
  const H = size.height ?? 450;
  const out: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img">`, `<rect width="${W}" height="${H}" fill="#ffffff"/>`];
  const top = chart.title ? 50 : 20;
  if (chart.title) out.push(`<text x="${W / 2}" y="30" text-anchor="middle" font-size="18" font-weight="bold" fill="#111827" ${FONT}>${xmlEscape(clip(chart.title, 80))}</text>`);
  const legendItems = chart.type === 'pie' ? chart.categories : chart.series.map((s) => s.name);
  const legendH = legendItems.length > 1 || chart.type === 'pie' ? 28 : 0;

  if (chart.type === 'pie') {
    const values = chart.series[0]!.values;
    const total = values.reduce((a, b) => a + b, 0);
    const cx = W * 0.36;
    const cy = top + (H - top - 20) / 2;
    const r = Math.min(W * 0.3, (H - top - 30) / 2);
    let angle = -Math.PI / 2;
    values.forEach((v, i) => {
      const color = CHART_COLORS[i % CHART_COLORS.length]!;
      const share = total > 0 ? v / total : 0;
      if (share >= 0.9999) {
        out.push(`<circle cx="${round(cx)}" cy="${round(cy)}" r="${round(r)}" fill="${color}"/>`);
      } else if (share > 0) {
        const end = angle + share * 2 * Math.PI;
        const [x1, y1, x2, y2] = [cx + r * Math.cos(angle), cy + r * Math.sin(angle), cx + r * Math.cos(end), cy + r * Math.sin(end)];
        out.push(`<path d="M${round(cx)},${round(cy)} L${round(x1)},${round(y1)} A${round(r)},${round(r)} 0 ${share > 0.5 ? 1 : 0} 1 ${round(x2)},${round(y2)} Z" fill="${color}" stroke="#ffffff" stroke-width="1"/>`);
        angle = end;
      }
      const ly = top + 10 + i * 20;
      if (ly < H - 10) {
        out.push(`<rect x="${round(W * 0.7)}" y="${ly - 10}" width="12" height="12" fill="${color}"/>`);
        out.push(`<text x="${round(W * 0.7 + 18)}" y="${ly}" font-size="12" fill="#111827" ${FONT}>${xmlEscape(clip(chart.categories[i] ?? '', 22))} (${total > 0 ? round(share * 100) : '0'}%)</text>`);
      }
    });
    out.push('</svg>');
    return out.join('\n');
  }

  const left = 70;
  const right = W - 20;
  const bottom = H - 50 - legendH;
  const all = chart.series.flatMap((s) => s.values);
  const ticks = niceTicks(Math.min(0, ...all), Math.max(0, ...all));
  const lo = ticks[0]!;
  const hi = ticks[ticks.length - 1]!;
  const y = (v: number) => bottom - ((v - lo) / (hi - lo || 1)) * (bottom - top);
  for (const t of ticks) {
    out.push(`<line x1="${left}" y1="${round(y(t))}" x2="${right}" y2="${round(y(t))}" stroke="${t === 0 ? '#6b7280' : '#e5e7eb'}" stroke-width="1"/>`);
    out.push(`<text x="${left - 8}" y="${round(y(t) + 4)}" text-anchor="end" font-size="11" fill="#374151" ${FONT}>${formatTick(t)}</text>`);
  }
  const n = chart.categories.length;
  const band = (right - left) / n;
  const maxLabel = Math.max(3, Math.floor(band / 7));
  chart.categories.forEach((c, i) => {
    out.push(`<text x="${round(left + band * (i + 0.5))}" y="${bottom + 18}" text-anchor="middle" font-size="11" fill="#374151" ${FONT}>${xmlEscape(clip(c, maxLabel))}</text>`);
  });
  chart.series.forEach((s, si) => {
    const color = CHART_COLORS[si % CHART_COLORS.length]!;
    if (chart.type === 'bar') {
      const inner = band * 0.8;
      const w = inner / chart.series.length;
      s.values.forEach((v, i) => {
        const x = left + band * i + band * 0.1 + w * si;
        const y0 = y(0);
        const y1 = y(v);
        out.push(`<rect x="${round(x)}" y="${round(Math.min(y0, y1))}" width="${round(Math.max(1, w - 1))}" height="${round(Math.abs(y1 - y0))}" fill="${color}"/>`);
      });
    } else {
      const points = s.values.map((v, i) => `${round(left + band * (i + 0.5))},${round(y(v))}`);
      out.push(`<polyline points="${points.join(' ')}" fill="none" stroke="${color}" stroke-width="2.5"/>`);
      for (const p of points) out.push(`<circle cx="${p.split(',')[0]}" cy="${p.split(',')[1]}" r="3" fill="${color}"/>`);
    }
  });
  if (legendH) {
    let x = left;
    chart.series.forEach((s, si) => {
      const label = clip(s.name, 24);
      out.push(`<rect x="${round(x)}" y="${H - 26}" width="12" height="12" fill="${CHART_COLORS[si % CHART_COLORS.length]}"/>`);
      out.push(`<text x="${round(x + 16)}" y="${H - 16}" font-size="12" fill="#111827" ${FONT}>${xmlEscape(label)}</text>`);
      x += 30 + label.length * 7;
    });
  }
  out.push('</svg>');
  return out.join('\n');
}

/** Refuses an SVG that could run code or pull in outside resources. */
export function assertSafeSvg(svg: string): void {
  const problem =
    /<\s*script/i.test(svg) ? 'a script' :
    /<\s*foreignObject/i.test(svg) ? 'embedded HTML' :
    /\son[a-z]+\s*=/i.test(svg) ? 'an event handler' :
    /<\s*(image|use|iframe|object|embed|animate|set)\b/i.test(svg) ? 'an embedded or animated resource' :
    /(href|src)\s*=\s*["']\s*(?!#)/i.test(svg) ? 'a link to another resource' :
    /url\(\s*["']?\s*(?!#)/i.test(svg) ? 'a reference to another resource' :
    /<!ENTITY|<!DOCTYPE/i.test(svg) ? 'a document type declaration' :
    /@import/i.test(svg) ? 'a style import' :
    undefined;
  if (problem) throw new ArtifactError(`The SVG drawing contains ${problem}, which is not allowed in a generated file.`, 'unsafe_content');
  if (!/^\s*(<\?xml[^>]*\?>\s*)?<svg[\s>]/i.test(svg)) throw new ArtifactError('The drawing is not an SVG document.', 'unsafe_content');
}

export interface PngImage {
  bytes: Uint8Array;
  width: number;
  height: number;
}

/** Rasterises an SVG with sharp (librsvg). The SVG must pass `assertSafeSvg`. */
export async function svgToPng(svg: string, options: { width?: number } = {}): Promise<PngImage> {
  assertSafeSvg(svg);
  const pipeline = sharp(Buffer.from(svg, 'utf8'), { density: 144, limitInputPixels: 40_000_000 });
  const { data, info } = await (options.width ? pipeline.resize({ width: options.width }) : pipeline).png().toBuffer({ resolveWithObject: true });
  return { bytes: new Uint8Array(data), width: info.width, height: info.height };
}

const MAX_IMAGE_SIDE = 2000;

/** Checks that bytes are a real image, strips metadata and returns a PNG no larger than 2000 px on a side. */
export async function normalizePng(input: Uint8Array): Promise<PngImage> {
  try {
    const { data, info } = await sharp(input, { limitInputPixels: 40_000_000 }).rotate().resize({ width: MAX_IMAGE_SIDE, height: MAX_IMAGE_SIDE, fit: 'inside', withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
    return { bytes: new Uint8Array(data), width: info.width, height: info.height };
  } catch {
    throw new ArtifactError('An image in the specification is not a readable image.', 'unsafe_content');
  }
}

/** The PNG for an image given either as base64 PNG or as SVG. */
export async function resolveImage(image: { pngBase64?: string | undefined; svg?: string | undefined }): Promise<PngImage> {
  if (image.svg !== undefined) return svgToPng(image.svg);
  return normalizePng(new Uint8Array(Buffer.from(image.pngBase64 ?? '', 'base64')));
}
