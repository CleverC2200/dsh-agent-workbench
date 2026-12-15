const entities = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
export function operationsTooltipText(value) {
  return String(value ?? '')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<span\b[^>]*>[\s\S]*?<\/span>/gi, '● ')
    .replace(/<\/?(?:b|strong|div|p)\b[^>]*>/gi, '')
    .replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (entity) => entities[entity.slice(1, -1)])
    .replace(/(?:NaN|undefined|null)(件|张|%)?/g, '—')
    .replace(/—(件|张|%)/g, '—')
    .trim();
}
export function operationsTooltip(tooltip = {}) {
  const formatter = tooltip.formatter;
  return {
    ...tooltip,
    renderMode: 'richText',
    confine: true,
    textStyle: {
      ...tooltip.textStyle,
      fontSize: 12,
      lineHeight: 23,
      width: 280,
      overflow: 'break',
      rich: {
        ...tooltip.textStyle?.rich,
        heading: { fontSize: 13, fontWeight: 'bold', lineHeight: 27 },
        metric: { fontWeight: 'bold' },
      },
    },
    ...(typeof formatter === 'function'
      ? {
          formatter: (...args) => {
            const lines = operationsTooltipText(formatter(...args)).split('\n');
            return lines
              .map((line, index) =>
                index === 0 && lines.length > 1
                  ? '{heading|' + line + '}'
                  : line.replace(/([：:]\s*)([\d,]+(?:\.\d+)?(?:万|件|张|%)?)/g, '$1{metric|$2}'),
              )
              .join('\n');
          },
        }
      : {}),
  };
}
