import React, { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import reference from './sales-plan-metric-reference.json' with { type: 'json' };

const feishuUrl =
  'https://klvcodtump.feishu.cn/base/LikDby3IGaWeJUs11EucGA1LnAg?table=tblWv1O0NymjmWxk&view=vewtJEea2C';

type LocalMetric = {
  name: string;
  definition: string;
  formula: string;
  unit?: string;
  timeBasis?: string;
  exclusions?: string;
};

const pending = {
  urgent: {
    name: '紧急补货预警',
    definition: '当前分仓缺货量大于 0 的 SKU 计入紧急补货，即使补货指导量为 0 也保留。',
    formula:
      '补货指导量为紧急 SKU 的建议补货量之和。调拨中量含备单和在途，抵扣后建议补货量可为 0。',
  },
  overstock: {
    name: '滞库风险预警',
    definition: '展示需跟进的滞库 SKU 及相关库存量。',
    formula: '按分仓货龄结构中识别为滞库的 SKU 统计。',
  },
} satisfies Record<string, LocalMetric>;

export type MetricId = keyof typeof reference.records | keyof typeof pending;
type Help = { title: string; explanation?: string; ids: readonly MetricId[] };
const MetricContext = createContext<((help: Help, origin: HTMLButtonElement) => void) | null>(null);
function lookup(id: MetricId): LocalMetric {
  return id in reference.records
    ? reference.records[id as keyof typeof reference.records]
    : pending[id as keyof typeof pending];
}

export function SalesPlanMetricHelpProvider({ children }: { children: React.ReactNode }) {
  const [help, setHelp] = useState<Help | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const origin = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (help && !dialog.current?.open) dialog.current?.showModal();
  }, [help]);
  return (
    <MetricContext.Provider
      value={(next, button) => {
        origin.current = button;
        setHelp(next);
      }}
    >
      {children}
      <dialog
        ref={dialog}
        className="sales-plan-task-dialog sales-plan-metric-dialog"
        aria-label={help?.title}
        onClose={() => {
          setHelp(null);
          origin.current?.focus({ preventScroll: true });
        }}
      >
        {help && (
          <>
            <header className="sales-plan-metric-dialog-heading">
              <div>
                <h2>{help.title}</h2>
                <p>指标口径</p>
              </div>
              <button
                type="button"
                className="sales-plan-secondary"
                aria-label="关闭指标说明"
                onClick={() => dialog.current?.close()}
              >
                ×
              </button>
            </header>
            <div className="sales-plan-metric-dialog-body">
              {help.explanation && <p>{help.explanation}</p>}
              {help.ids.map((id) => {
                const metric = lookup(id);
                return (
                  <section className="sales-plan-definition" key={id}>
                    {(help.ids.length > 1 || metric.name !== help.title) && <h3>{metric.name}</h3>}
                    <h4>指标定义</h4>
                    <p>{metric.definition}</p>
                    <div className="sales-plan-formula">
                      <h4>指标公式</h4>
                      <p>{metric.formula || '目录未登记公式。'}</p>
                    </div>
                    {(metric.unit || metric.timeBasis || metric.exclusions) && (
                      <dl className="sales-plan-metric-basis">
                        {metric.unit && (
                          <div>
                            <dt>目录单位</dt>
                            <dd>{metric.unit}</dd>
                          </div>
                        )}
                        {metric.timeBasis && (
                          <div>
                            <dt>统计周期</dt>
                            <dd>{metric.timeBasis}</dd>
                          </div>
                        )}
                        {metric.exclusions && (
                          <div>
                            <dt>排除口径</dt>
                            <dd>{metric.exclusions}</dd>
                          </div>
                        )}
                      </dl>
                    )}
                    <small>
                      {id in reference.records
                        ? '飞书 · ' + reference.source
                        : '预警分级规则待对应'}
                    </small>
                  </section>
                );
              })}
              <footer className="sales-plan-metric-sources">
                <a href={feishuUrl} target="_blank" rel="noreferrer">
                  打开飞书指标表
                </a>
              </footer>
            </div>
          </>
        )}
      </dialog>
    </MetricContext.Provider>
  );
}

export function SalesPlanMetricHelp({ title, ids, explanation }: Help) {
  const open = useContext(MetricContext);
  if (!open) return null;
  return (
    <button
      className="sales-plan-metric-help"
      type="button"
      aria-haspopup="dialog"
      aria-label={title + '指标说明'}
      title="查看指标说明"
      onClick={(event) => open({ title, ids, explanation }, event.currentTarget)}
    >
      ?
    </button>
  );
}
