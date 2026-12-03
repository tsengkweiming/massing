/**
 * English labels for PLATEAU bldg:usage codes (BuildingUsage codelist,
 * i-UR / PLATEAU 標準製品仕様書). The UI is English-only (docs/ui-glossary.md);
 * the Japanese labels stay in pack.json `usageLabels` for reference.
 */
export const PLATEAU_USAGE_EN: Readonly<Record<string, string>> = {
  '401': 'Office',
  '402': 'Commercial',
  '403': 'Accommodation',
  '404': 'Mixed commercial',
  '411': 'Detached house',
  '412': 'Apartment building',
  '413': 'House with shop',
  '414': 'Apartment with shops',
  '415': 'House with workshop',
  '421': 'Government',
  '422': 'Education, culture and welfare',
  '431': 'Transport and warehouse',
  '441': 'Factory',
  '451': 'Agriculture, forestry and fishery',
  '452': 'Utility',
  '453': 'Defence',
  '454': 'Other',
  '461': 'Unknown',
};

/** English label for a usage code; 0 / missing -> "Unknown". */
export function usageLabelEn(code: number): string {
  if (!code) return 'Unknown';
  return PLATEAU_USAGE_EN[String(code)] ?? `Usage ${code}`;
}
