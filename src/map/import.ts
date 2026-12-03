/**
 * Read a site boundary from an uploaded GeoJSON or KML file.
 *
 * The site is a single outer ring. When a file holds more than that (several
 * polygons, holes), the largest outer ring is used and a warning says so.
 * KML is parsed with a small regex reader instead of DOMParser so the same
 * code runs in Vitest (Node) and the browser.
 */

import { type LonLat, normalizeRing, polygonArea, ringCenter, ringToLocal } from './geometry';
import { createSiteFrame } from '@/data/crs';

export interface ImportResult {
  ring: LonLat[];
  warnings: string[];
}

type Position = number[];

function toRing(coords: Position[]): LonLat[] {
  return normalizeRing(coords.map((c) => [Number(c[0]), Number(c[1])] as LonLat));
}

function ringArea(ring: LonLat[]): number {
  if (ring.length < 3) return 0;
  const [lon, lat] = ringCenter(ring);
  return polygonArea(ringToLocal(createSiteFrame(lon, lat), ring));
}

function pickLargest(polygons: Position[][][], warnings: string[]): LonLat[] {
  if (polygons.length === 0) throw new Error('The file contains no Polygon or MultiPolygon');
  if (polygons.length > 1) warnings.push(`The file contains ${polygons.length} polygons; only the largest one is used`);
  let best: LonLat[] = [];
  let bestArea = -1;
  for (const poly of polygons) {
    if (poly.length > 1) warnings.push('Polygon inner rings (holes) were ignored');
    const outer = poly[0];
    if (!outer) continue;
    const ring = toRing(outer);
    const a = ringArea(ring);
    if (a > bestArea) {
      bestArea = a;
      best = ring;
    }
  }
  return best;
}

function collectGeoJsonPolygons(node: unknown, out: Position[][][]): void {
  if (!node || typeof node !== 'object') return;
  const obj = node as Record<string, unknown>;
  switch (obj['type']) {
    case 'FeatureCollection':
      for (const f of (obj['features'] as unknown[]) ?? []) collectGeoJsonPolygons(f, out);
      return;
    case 'Feature':
      collectGeoJsonPolygons(obj['geometry'], out);
      return;
    case 'GeometryCollection':
      for (const g of (obj['geometries'] as unknown[]) ?? []) collectGeoJsonPolygons(g, out);
      return;
    case 'Polygon':
      out.push(obj['coordinates'] as Position[][]);
      return;
    case 'MultiPolygon':
      for (const p of obj['coordinates'] as Position[][][]) out.push(p);
      return;
    default:
      return;
  }
}

export function parseGeoJson(text: string): ImportResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Not valid JSON');
  }
  const warnings: string[] = [];
  const polygons: Position[][][] = [];
  collectGeoJsonPolygons(data, polygons);
  const ring = pickLargest(polygons, warnings);
  const crs = (data as { crs?: { properties?: { name?: string } } }).crs?.properties?.name;
  if (crs && !/CRS84|4326/.test(crs)) {
    // RFC 7946 GeoJSON is always WGS84 lon/lat. Old files may declare a
    // projected CRS; we do not reproject them silently.
    throw new Error(`The GeoJSON declares coordinate system ${crs}; convert it to WGS84 (EPSG:4326) first`);
  }
  return finish(ring, warnings);
}

function parseKmlCoordinates(text: string): Position[] {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((tuple) => tuple.split(',').map(Number));
}

export function parseKml(text: string): ImportResult {
  const warnings: string[] = [];
  const polygons: Position[][][] = [];
  const tag = (name: string) => `<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`;
  const polyRe = new RegExp(tag('Polygon'), 'gi');
  for (const pm of text.matchAll(polyRe)) {
    const body = pm[1];
    const outer = new RegExp(tag('outerBoundaryIs'), 'i').exec(body);
    if (!outer) continue;
    const coords = new RegExp(tag('coordinates'), 'i').exec(outer[1]);
    if (!coords) continue;
    const poly: Position[][] = [parseKmlCoordinates(coords[1])];
    // Holes only matter for the "holes ignored" warning; keep placeholders.
    const holes = [...body.matchAll(new RegExp(tag('innerBoundaryIs'), 'gi'))].length;
    for (let h = 0; h < holes; h++) poly.push([]);
    polygons.push(poly);
  }
  return finish(pickLargest(polygons, warnings), warnings);
}

function finish(ring: LonLat[], warnings: string[]): ImportResult {
  if (ring.length < 3) throw new Error('A polygon needs at least 3 vertices');
  for (const [lon, lat] of ring) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      throw new Error('Coordinates are outside the longitude/latitude range; the file may not be WGS84');
    }
  }
  return { ring, warnings: [...new Set(warnings)] };
}

/** Dispatch on file extension, then on content sniffing. */
export function parseSiteFile(name: string, text: string): ImportResult {
  const lower = name.toLowerCase();
  if (lower.endsWith('.kml')) return parseKml(text);
  if (lower.endsWith('.geojson') || lower.endsWith('.json')) return parseGeoJson(text);
  return text.trimStart().startsWith('<') ? parseKml(text) : parseGeoJson(text);
}
