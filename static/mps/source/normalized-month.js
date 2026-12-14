export const months = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];
export function normalizedMonth(value) {
  if (typeof value !== 'string') return null;
  const numeric = /^(\d{4})-(0?[1-9]|1[0-2])$/.exec(value);
  if (numeric) return `${numeric[1]}-${numeric[2].padStart(2, '0')}`;
  const chinese = /^(\d{4})年(0?[1-9]|1[0-2])月$/.exec(value);
  if (chinese) return `${chinese[1]}-${chinese[2].padStart(2, '0')}`;
  const match = /^([a-z]{3})-(\d{2})$/i.exec(value);
  const index = match ? months.indexOf(match[1].toLowerCase()) : -1;
  return index < 0 ? null : `20${match[2]}-${String(index + 1).padStart(2, '0')}`;
}
