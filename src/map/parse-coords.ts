/**
 * Parse coordinates typed or pasted into the search box. Runs locally, so a
 * coordinate query never leaves the browser.
 *
 * Accepted forms
 *   35.681236, 139.767125          lat, lon (Google Maps copy order)
 *   139.767125 35.681236           lon first is detected when |first| > 90
 *   35°40'52.5"N 139°46'1.6"E      DMS with hemisphere letters, either order
 *   北緯35度40分52秒 東経139度46分2秒  Japanese / Chinese DMS (東經 also accepted)
 */

export interface ParsedCoords {
  lon: number;
  lat: number;
}

function toAsciiPunctuation(s: string): string {
  return s
    .replace(/[，、]/g, ',') // ， 、
    .replace(/．/g, '.') // ．
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xff10 + 48)) // full-width digits
    .replace(/[－−]/g, '-') // － −
    .trim();
}

function valid(lat: number, lon: number): ParsedCoords | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

const DECIMAL = /^(-?\d+(?:\.\d+)?)\s*(?:,|\s)\s*(-?\d+(?:\.\d+)?)$/;

const DMS =
  /(北緯|南緯|東経|西経|東經|西經)?\s*(\d+(?:\.\d+)?)\s*[°º度]\s*(?:(\d+(?:\.\d+)?)\s*['′’分])?\s*(?:(\d+(?:\.\d+)?)\s*(?:"|″|”|''|秒))?\s*([NSEW])?/gi;

export function parseCoordinates(input: string): ParsedCoords | null {
  const s = toAsciiPunctuation(input);
  if (s.length === 0) return null;

  const dec = DECIMAL.exec(s);
  if (dec) {
    const a = Number(dec[1]);
    const b = Number(dec[2]);
    // Lon-first is unambiguous only when the first value cannot be a latitude.
    return Math.abs(a) > 90 ? valid(b, a) : valid(a, b);
  }

  const parts: { value: number; axis: 'lat' | 'lon' | null }[] = [];
  for (const m of s.matchAll(DMS)) {
    if (!m[2]) continue;
    const deg = Number(m[2]);
    const min = m[3] ? Number(m[3]) : 0;
    const sec = m[4] ? Number(m[4]) : 0;
    if (min >= 60 || sec >= 60) return null;
    let value = deg + min / 60 + sec / 3600;
    const prefix = m[1] ?? '';
    const letter = (m[5] ?? '').toUpperCase();
    let axis: 'lat' | 'lon' | null = null;
    if (prefix.endsWith('緯') || letter === 'N' || letter === 'S') axis = 'lat';
    if (prefix.startsWith('東') || prefix.startsWith('西') || letter === 'E' || letter === 'W') axis = 'lon';
    if (prefix === '南緯' || prefix.startsWith('西') || letter === 'S' || letter === 'W') value = -value;
    parts.push({ value, axis });
  }
  if (parts.length !== 2) return null;
  const [p, q] = parts;
  if (p.axis === 'lon' || q.axis === 'lat') return valid(q.value, p.value);
  return valid(p.value, q.value);
}
