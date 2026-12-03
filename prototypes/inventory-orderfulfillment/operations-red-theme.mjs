export const operationsRedThemeCss = `
:root{--bg:#f7f8fa;--ink:#20232a;--sub:#626b78;--muted:#858c96;--line:#e3e6ea;--brand:#c91029;--brand2:#df1732;--brandbg:#fff0f2;--ok:#059669;--warn:#d97706;--bad:#dc2626;--shadow:0 1px 3px rgba(32,35,42,.04),0 5px 16px rgba(32,35,42,.035)}
.header{background:linear-gradient(115deg,#c91029 0%,#df1732 70%,#e83b52 100%);color:#fff;border-bottom:1px solid #c91029}
.header:after{background:radial-gradient(circle,rgba(255,225,231,.16),transparent 70%)}
.hd-title .badge{background:rgba(255,255,255,.12);color:#fff0f3;border-color:rgba(255,255,255,.25)}
.hd-sub,.hd-meta{color:#f7dfe5}.hd-meta b{color:#fff}
#mCheck{color:#fff0f3!important}
.tab.on{background:#fff0f2;color:#d0132c;border-color:#f5d2d8;box-shadow:none}
.kpi:after{background:#cbd1d9}
.tag.bad{background:#fee2e2;color:#b91c1c}.tag.warn{background:#fef3c7;color:#b45309}.tag.ok{background:#d1fae5;color:#047857}
.tag.info{background:#fff0f2;color:#c91029}
.btn:hover{border-color:#f5b7c1}
tbody tr:hover td{background:#fffafb}tbody tr.clickable:hover td{background:#fff0f2}
`;

export function operationsRedChartPalette(source) {
  const colors = {
    '#3b82f6': '#df1732',
    '#60a5fa': '#94a3b8',
    '#93c5fd': '#cbd5e1',
    '#1e40af': '#475569',
  };
  return source
    .replace("{k:'rate95',n:'95%以上',c:'#3b82f6'}", "{k:'rate95',n:'95%以上',c:'#059669'}")
    .replace("{k:'rate90_95',n:'90-95%',c:'#60a5fa'}", "{k:'rate90_95',n:'90-95%',c:'#34b39a'}")
    .replace(/#[\da-f]{6}\b/gi, (color) => colors[color.toLowerCase()] ?? color);
}
