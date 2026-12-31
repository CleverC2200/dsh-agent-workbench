import { productSearch } from './table-presentation.js';
import { displayMonth } from './month-display.js';
import { createProductNameLookup } from './source-projections.js';
import { matchesCategories } from './category-filter.js';
import { createMonthPicker } from './month-picker.js';
import { useStepViewField } from './step-view-state.js';
const kinds = {
  'inventory-days': ['库存下限', '库存', '安全天数下限'],
  'resource-unavailable': ['资源停用', '产能', '停用资源'],
  'production-days': ['生产天数上限', '产能', '可用生产天数上限'],
  'self-only': ['必须自产', '工艺', '禁止委外'],
  'transfer-limit': ['调拨上限', '调拨', '单月调拨上限（吨）'],
  'cost-limit': ['代工成本上限', '成本', '成本增幅上限（%）'],
  'lead-days': ['新品提前期', '业务', '提前期下限（天）'],
};
const statuses = {
  applied: '已参与计算',
  met: '满足约束',
  conflict: '存在冲突',
  warning: '待决策建议',
  pending: '待补计算输入',
  draft: '待完善参数',
  disabled: '已停用',
  expired: '本版未生效',
};
const ruleId = (rule, index) => rule.id || `legacy-${index}`;
export function createConstraintPanel(react, { Dialog }) {
  const h = react.createElement;
  const MonthPicker = createMonthPicker(react);
  return function ConstraintPanel({
    view,
    draft,
    result,
    update,
    bases,
    table,
    card,
    previewRules,
    turnoverSupplements,
    children,
    disabled,
    selectedCategories = [],
  }) {
    const productName = react.useMemo(
      () => createProductNameLookup(draft.products),
      [draft.products],
    );
    const [hardOnly, setHardOnly] = useStepViewField(
      react,
      view,
      'ConstraintPanel.hardOnly',
      false,
    );
    const [advancedOpen, setAdvancedOpen] = useStepViewField(
      react,
      view,
      'ConstraintPanel.advancedOpen',
      false,
    );
    const [editor, setEditor] = react.useState(null);
    const [error, setError] = react.useState('');
    const [invalidMonths, setInvalidMonths] = react.useState({});
    const [proposal, setProposal] = react.useState(null);
    const [historyOpen, setHistoryOpen] = useStepViewField(
      react,
      view,
      'ConstraintPanel.historyOpen',
      false,
    );
    const [query, setQuery] = react.useState('');
    const term = query.trim().toLocaleLowerCase();
    const matchesRule = (rule) =>
      !term ||
      [rule.code, rule.description, rule.target, rule.code && productName(rule.code)].some(
        (value) =>
          String(value ?? '')
            .toLocaleLowerCase()
            .includes(term),
      );
    const rules = draft.constraints?.rules?.local ?? [];
    const comparePlan =
      editor &&
      ['transfer-limit', 'cost-limit', 'lead-days', 'self-only'].includes(editor.rule.effect.kind);
    const editedRule = editor && {
      ...editor.rule,
      accepted: editor.rule.strength === '软' ? false : editor.rule.accepted,
      target: [editor.rule.base || '全部基地', editor.rule.code || editor.rule.productCategory]
        .filter(Boolean)
        .join(' / '),
    };
    const editedRules = editor && [
      ...rules.filter((_, index) => index !== editor.index),
      editedRule,
    ];
    const planPreview = react.useMemo(() => {
      if (!comparePlan || !previewRules || Object.values(invalidMonths).some(Boolean)) return [];
      try {
        return previewRules(editedRules).ruleEvaluations.filter(
          (entry) => entry.ruleId === editor.rule.id,
        );
      } catch {
        return [];
      }
    }, [editor, invalidMonths, draft, result, comparePlan]);
    const inCategory = (rule) =>
      !selectedCategories.length ||
      (rule.productCategory
        ? matchesCategories(rule.productCategory, selectedCategories)
        : !rule.code ||
          result.rows.some(
            (row) =>
              row.code === rule.code &&
              (!rule.base || rule.base === row.base) &&
              matchesCategories(row.category, selectedCategories),
          ));
    const evaluations = (result.ruleEvaluations ?? []).filter((entry) => {
      const rule = rules.find((rule, index) => ruleId(rule, index) === entry.ruleId);
      return !rule || inCategory(rule);
    });
    const priority = [
      'conflict',
      'draft',
      'pending',
      'warning',
      'applied',
      'met',
      'expired',
      'disabled',
    ];
    const state = (rule, index) => {
      const rows = evaluations.filter((row) => row.ruleId === ruleId(rule, index));
      return priority.find((status) => rows.some((row) => row.status === status)) || 'draft';
    };
    const saveRules = (next, rule, action) =>
      update({
        constraints: {
          ...draft.constraints,
          safetyDays: draft.constraints?.safetyDays ?? [],
          rules: {
            ...draft.constraints?.rules,
            local: next,
            history: [
              ...(draft.constraints?.rules?.history ?? []),
              {
                at: new Date().toISOString(),
                ruleId: rule.id,
                description: rule.description,
                action,
              },
            ],
          },
        },
      });
    const edit = (rule, index) => {
      setError('');
      setInvalidMonths({});
      setEditor({
        index,
        rule: {
          ...rule,
          id: ruleId(rule, index),
          effect: rule.effect ? { ...rule.effect } : { kind: 'inventory-days', value: null },
        },
      });
    };
    const toggle = (rule, index, enabled) => {
      const next = { ...rule, id: ruleId(rule, index), enabled };
      saveRules(
        rules.map((item, position) => (position === index ? next : item)),
        next,
        enabled ? '启用' : '停用',
      );
    };
    const ruleOf = (entry) => rules.find((rule, index) => ruleId(rule, index) === entry.ruleId);
    const summary = (values) => {
      const loads = values.resourceLoads ?? [];
      return loads.length && loads.every((row) => row.gapTons !== null)
        ? Math.max(
            ...result.months
              .slice(0, 3)
              .map((month) =>
                Math.max(
                  0,
                  ...['tunnel', 'forming'].map((kind) =>
                    loads
                      .filter((row) => row.month === month && row.kind === kind)
                      .reduce((sum, row) => sum + row.gapTons, 0),
                  ),
                ),
              ),
          )
        : null;
    };
    const preview = (entry) => {
      const index = rules.findIndex((rule, index) => ruleId(rule, index) === entry.ruleId);
      const alternative = previewRules(
        rules.map((rule, position) => (position === index ? { ...rule, enabled: false } : rule)),
      );
      setProposal({ entry, index, before: summary(result), after: summary(alternative) });
    };
    const controls = (rule, index) =>
      h(
        'div',
        { className: 'wf-rule-actions' },
        h(
          'button',
          { disabled, onClick: () => edit(rule, index), 'aria-label': `编辑约束${index + 1}` },
          '编辑',
        ),
        h(
          'button',
          {
            disabled,
            onClick: () => toggle(rule, index, rule.enabled === false),
            'aria-label': `${rule.enabled === false ? '启用' : '停用'}约束${index + 1}`,
          },
          rule.enabled === false ? '启用' : '停用',
        ),
        h(
          'button',
          {
            disabled,
            onClick: () =>
              saveRules(
                rules.filter((_, position) => position !== index),
                { ...rule, id: ruleId(rule, index) },
                '删除',
              ),
            'aria-label': `删除约束${index + 1}`,
          },
          '删除',
        ),
      );
    const patch = (values) => {
      setError('');
      setEditor({ ...editor, rule: { ...editor.rule, ...values } });
    };
    const field = (label, key, type = 'text', placeholder, accessibleLabel = label) =>
      h(
        'label',
        null,
        label,
        h('input', {
          type,
          'aria-label': accessibleLabel,
          placeholder,
          value: editor.rule[key] ?? '',
          onChange: (event) => patch({ [key]: event.target.value }),
        }),
      );
    const select = (label, value, options, change) =>
      h(
        'label',
        null,
        label,
        h(
          'select',
          { 'aria-label': label, value, onChange: (event) => change(event.target.value) },
          options.map(([value, name]) => h('option', { key: value, value }, name)),
        ),
      );
    return h(
      react.Fragment,
      null,
      card(
        '约束列表',
        h(
          react.Fragment,
          null,
          productSearch(h, query, setQuery, '搜索约束、产品编码或名称'),
          table(
            '约束列表',
            ['类别', '约束内容', '作用对象', '强度', '来源', '生效至', '计算状态', '操作'],
            rules.flatMap((rule, index) =>
              !matchesRule(rule) || !inCategory(rule) || (hardOnly && rule.strength !== '硬')
                ? []
                : [
                    [
                      rule.category || kinds[rule.effect?.kind]?.[1] || '待分类',
                      rule.description || '待填写',
                      [
                        rule.target || rule.base || '全部基地',
                        rule.code ? productName(rule.code) : '',
                      ]
                        .filter(Boolean)
                        .join(' / '),
                      h(
                        'span',
                        { className: 'wf-rule-strength', 'data-strength': rule.strength },
                        `${rule.strength}约束`,
                      ),
                      rule.source || '品类计划维护',
                      rule.until || '长期',
                      h(
                        'span',
                        { className: 'wf-rule-status', 'data-status': state(rule, index) },
                        statuses[state(rule, index)],
                      ),
                      controls(rule, index),
                    ],
                  ],
            ),
          ),
        ),
        h(
          'div',
          { className: 'wf-rule-actions' },
          h(
            'label',
            { className: 'wf-check' },
            h('input', {
              type: 'checkbox',
              checked: hardOnly,
              onChange: (event) => setHardOnly(event.target.checked),
            }),
            '仅看硬约束',
          ),
          h(
            'button',
            {
              className: 'dc-primary',
              disabled,
              onClick: () =>
                edit(
                  {
                    id: `${draft.id}-rule-${Date.now()}`,
                    description: '',
                    target: '全部基地',
                    category: '库存',
                    source: '品类计划维护',
                    strength: '硬',
                    from: draft.month,
                    until: '',
                    enabled: true,
                    base: '',
                    code: '',
                    productCategory: '',
                    effect: { kind: 'inventory-days', value: null },
                  },
                  rules.length,
                ),
            },
            '新增约束',
          ),
        ),
      ),
      turnoverSupplements,
      evaluations.length > 0 &&
        card(
          '冲突与放宽建议',
          evaluations.length
            ? table(
                '规则计算结果',
                ['规则', '月份', '结果', '影响单品', '计算依据与缺项', '处理'],
                evaluations.map((entry) => {
                  const rule = ruleOf(entry);
                  return [
                    rule?.description || '待完善规则',
                    entry.month,
                    h(
                      'span',
                      { className: 'wf-rule-status', 'data-status': entry.status },
                      statuses[entry.status],
                    ),
                    entry.affected,
                    entry.reason,
                    rule && ['conflict', 'warning'].includes(entry.status)
                      ? h(
                          'div',
                          { className: 'wf-rule-actions' },
                          h('button', { onClick: () => preview(entry) }, '预览放宽'),
                          rule.strength === '软' &&
                            !rule.accepted &&
                            h(
                              'button',
                              {
                                disabled,
                                onClick: () =>
                                  saveRules(
                                    rules.map((item) =>
                                      item === rule ? { ...item, accepted: true } : item,
                                    ),
                                    rule,
                                    '采用软约束',
                                  ),
                              },
                              '采用建议',
                            ),
                        )
                      : '—',
                  ];
                }),
              )
            : h('p', { className: 'wf-note' }, '暂无冲突或建议'),
        ),
      (draft.constraints?.rules?.history?.length ?? 0) > 0 &&
        h(
          'details',
          {
            className: 'dc-card wf-advanced mps-report-details',
            open: historyOpen,
            onToggle: (event) => {
              if (event.target === event.currentTarget) setHistoryOpen(event.currentTarget.open);
            },
          },
          h('summary', null, `约束变更记录（${draft.constraints?.rules?.history?.length ?? 0}条）`),
          table(
            '约束变更记录',
            ['时间', '约束内容', '操作'],
            [...(draft.constraints?.rules?.history ?? [])]
              .reverse()
              .slice(0, 50)
              .map((entry) => [entry.at, entry.description, entry.action]),
          ),
        ),
      h(
        'details',
        {
          className: 'dc-card wf-advanced mps-report-details',
          open: advancedOpen,
          onToggle: (event) => {
            if (event.target === event.currentTarget) setAdvancedOpen(event.currentTarget.open);
          },
        },
        h('summary', null, '高级配置：生产日历与资源分配'),
        (advancedOpen || !disabled) && h('div', { className: 'wf-advanced-body' }, children),
      ),
      editor &&
        h(
          Dialog,
          {
            title: editor.index < rules.length ? '编辑约束' : '新增约束',
            className: 'wf-constraint-dialog',
            close: () => setEditor(null),
            footer: h(
              'button',
              {
                className: 'dc-primary',
                disabled: Object.values(invalidMonths).some(Boolean),
                onClick: () => {
                  if (!editor.rule.description.trim()) {
                    setError('请填写约束内容');
                    return;
                  }
                  saveRules(editedRules, editedRule, editor.index < rules.length ? '修改' : '新增');
                  setEditor(null);
                },
              },
              '保存约束',
            ),
          },
          h(
            'div',
            { className: 'wf-rule-editor' },
            h(
              'fieldset',
              { className: 'wf-rule-section wf-rule-settings' },
              h('legend', null, '规则设置'),
              select(
                '规则类型',
                editor.rule.effect.kind,
                Object.entries(kinds).map(([value, item]) => [value, item[0]]),
                (kind) =>
                  patch({
                    category: kinds[kind][1],
                    accepted: false,
                    code: '',
                    productCategory: '',
                    effect:
                      kind === 'resource-unavailable'
                        ? { kind, resourceId: '' }
                        : kind === 'self-only'
                          ? { kind }
                          : { kind, value: null },
                  }),
              ),
              !['resource-unavailable', 'self-only'].includes(editor.rule.effect.kind) &&
                h(
                  'label',
                  null,
                  kinds[editor.rule.effect.kind][2].replace(/（.*）/, ''),
                  h(
                    'span',
                    { className: 'wf-rule-number' },
                    h('input', {
                      type: 'number',
                      min: 0,
                      'aria-label': '规则参数',
                      value: editor.rule.effect.value ?? '',
                      onChange: (event) =>
                        patch({
                          effect: {
                            ...editor.rule.effect,
                            value: event.target.value === '' ? null : Number(event.target.value),
                          },
                        }),
                    }),
                    h(
                      'span',
                      null,
                      editor.rule.effect.kind === 'transfer-limit'
                        ? '吨'
                        : editor.rule.effect.kind === 'cost-limit'
                          ? '%'
                          : '天',
                    ),
                  ),
                ),
              select(
                '约束强度',
                editor.rule.strength,
                [
                  ['硬', '硬约束'],
                  ['软', '软约束'],
                ],
                (strength) => patch({ strength, accepted: false }),
              ),
              h('div', { className: 'wf-rule-description' }, field('约束内容', 'description')),
              field('规则来源', 'source'),
            ),
            h(
              'fieldset',
              { className: 'wf-rule-section wf-rule-scope' },
              h('legend', null, '适用范围'),
              select(
                '作用基地',
                editor.rule.base || '',
                [['', '全部基地'], ...bases.map((base) => [base, base])],
                (base) => patch({ base }),
              ),
              !['resource-unavailable', 'production-days'].includes(editor.rule.effect.kind) &&
                field('产品编码', 'code', 'text', '全部产品', '产品编码（留空为全部）'),
              !['resource-unavailable', 'production-days'].includes(editor.rule.effect.kind) &&
                field('生产品类', 'productCategory', 'text', '全部品类', '生产品类（留空为全部）'),
              editor.rule.effect.kind === 'resource-unavailable' &&
                select(
                  '停用资源',
                  editor.rule.effect.resourceId,
                  [
                    ['', '请选择资源'],
                    ...(draft.resources ?? [])
                      .filter((resource) => !editor.rule.base || resource.base === editor.rule.base)
                      .map((resource) => [
                        resource.id,
                        `${resource.base} / ${resource.name || resource.id}`,
                      ]),
                  ],
                  (resourceId) => patch({ effect: { kind: 'resource-unavailable', resourceId } }),
                ),
            ),
            h(
              'fieldset',
              { className: 'wf-rule-section wf-rule-period' },
              h('legend', null, '生效时间'),
              h(MonthPicker, {
                label: '生效月份',
                value: editor.rule.from ?? '',
                allowEmpty: true,
                onValidityChange: (valid) =>
                  setInvalidMonths((current) => ({ ...current, from: !valid })),
                onChange: (from) => patch({ from }),
              }),
              h(MonthPicker, {
                label: '生效至',
                accessibleLabel: '生效至（留空为长期）',
                value: editor.rule.until ?? '',
                placeholder: '长期有效',
                allowEmpty: true,
                onValidityChange: (valid) =>
                  setInvalidMonths((current) => ({ ...current, until: !valid })),
                onChange: (until) => patch({ until }),
              }),
            ),
            comparePlan &&
              h(
                'fieldset',
                { className: 'wf-rule-section wf-rule-evidence' },
                h('legend', null, '方案核对输入'),
                h('p', { className: 'dc-card-note' }, '保存约束后，请在页头保存调整。'),
                h(
                  'div',
                  { 'aria-label': '方案核对预览', role: 'group' },
                  planPreview.length
                    ? planPreview.map((entry, index) =>
                        h(
                          'p',
                          { key: index, className: 'dc-card-note' },
                          [
                            entry.month && displayMonth(entry.month),
                            statuses[entry.status],
                            entry.reason,
                          ]
                            .filter(Boolean)
                            .join(' · '),
                        ),
                      )
                    : '请补全有效的约束参数后查看预览。',
                ),
                h(
                  'div',
                  { className: 'wf-rule-evidence-scroll' },
                  h(
                    'table',
                    { 'aria-label': '方案核对输入' },
                    h(
                      'thead',
                      null,
                      h(
                        'tr',
                        null,
                        h('th', { scope: 'col' }, '月份'),
                        h(
                          'th',
                          { scope: 'col' },
                          `方案值（${
                            ['transfer-limit', 'self-only'].includes(editor.rule.effect.kind)
                              ? '吨'
                              : editor.rule.effect.kind === 'cost-limit'
                                ? '%'
                                : '天'
                          }）`,
                        ),
                        h('th', { scope: 'col' }, '来源或计算依据'),
                      ),
                    ),
                    h(
                      'tbody',
                      null,
                      ...result.months.slice(0, 3).map((month) => {
                        const entry = editor.rule.observations?.find((row) => row.month === month);
                        const set = (changes) =>
                          patch({
                            observations: [
                              ...(editor.rule.observations ?? []).filter(
                                (row) => row.month !== month,
                              ),
                              {
                                month,
                                value: entry?.value ?? null,
                                source: entry?.source ?? '',
                                ...changes,
                              },
                            ],
                          });
                        return h(
                          'tr',
                          { key: month },
                          h('th', { scope: 'row' }, displayMonth(month)),
                          h(
                            'td',
                            null,
                            h('input', {
                              type: 'number',
                              'aria-label': `${month} 方案核对值`,
                              value: entry?.value ?? '',
                              onChange: (event) =>
                                set({
                                  value:
                                    event.target.value === '' ? null : Number(event.target.value),
                                }),
                            }),
                          ),
                          h(
                            'td',
                            null,
                            h('input', {
                              'aria-label': `${month} 核对来源`,
                              value: entry?.source ?? '',
                              onChange: (event) => set({ source: event.target.value }),
                            }),
                          ),
                        );
                      }),
                    ),
                  ),
                ),
              ),
            error && h('p', { role: 'alert', className: 'wf-rule-error' }, error),
          ),
        ),
      proposal &&
        h(
          Dialog,
          {
            title: '放宽约束预览',
            close: () => setProposal(null),
            footer: h(
              'div',
              { className: 'wf-rule-actions' },
              h('button', { onClick: () => setProposal(null) }, '保留原约束'),
              h(
                'button',
                {
                  disabled,
                  onClick: () => {
                    toggle(rules[proposal.index], proposal.index, false);
                    setProposal(null);
                  },
                },
                '停用该约束并重算',
              ),
            ),
          },
          h('p', null, ruleOf(proposal.entry)?.description),
          h(
            'p',
            null,
            proposal.before !== null && proposal.after !== null
              ? `本版各月最大资源缺口：${Math.round(proposal.before)}吨；停用此规则后：${Math.round(proposal.after)}吨。`
              : '当前资源分配或生产输入不完整，无法量化放宽收益。停用规则也不能证明计划已可执行。',
          ),
          h(
            'p',
            { className: 'wf-note' },
            '预览不修改配置。采用后仅停用这条规则并记录变更，需求量保持不变。',
          ),
        ),
    );
  };
}
