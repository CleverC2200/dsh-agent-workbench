import { bindPeopleSearch } from './warning-people-search.js';
const escape = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const bases = ['华东', '华南', '西南', '遂平', '郑州'];
export async function renderOwnerDirectory(
  main,
  api,
  { canWrite = true, writeReason = '', enhanceSelect, confirmDelete, back } = {},
) {
  main.classList.remove('am-editing');
  main.classList.add('am-owner-page');
  const view = document.createElement('section');
  view.className = 'am-owner-view';
  main.replaceChildren(view);
  if (back) {
    const link = document.createElement('button');
    link.className = 'am-owner-back';
    link.textContent = '← 返回' + back.textContent;
    link.onclick = () => {
      back.click();
      back.focus();
    };
    main.prepend(link);
  }
  let owners = [],
    defaults = [],
    regions = [],
    regionError = '',
    branches = [],
    categories = [],
    revision = 0,
    filter = '',
    keyword = '',
    busy = false;
  const active = () => main.contains(view);
  async function load() {
    view.innerHTML = '<p role="status">正在加载责任人清单…</p>';
    try {
      const result = await api({ op: 'owner-directory' });
      if (!active()) return;
      owners = result.owners;
      defaults = result.defaults ?? [];
      regions = result.regions ?? [];
      regionError = result.regionError || '';
      branches = result.branches ?? [];
      categories = result.categories;
      revision = result.revision;
      render();
    } catch (error) {
      if (!active()) return;
      view.innerHTML =
        '<p role="alert">' + escape(error.message) + '</p><button data-retry>重新加载</button>';
      view.querySelector('[data-retry]').onclick = load;
    }
  }
  async function save(next) {
    if (busy || !canWrite) return false;
    busy = true;
    view.querySelectorAll('button').forEach((button) => (button.disabled = true));
    try {
      const result = await api({ op: 'owner-directory-save', revision, owners: next });
      if (!active()) return false;
      owners = result.owners;
      revision = result.revision;
      return true;
    } catch (error) {
      if (active()) view.querySelector('[data-status]').textContent = error.message;
      return false;
    } finally {
      busy = false;
      if (active()) view.querySelectorAll('button').forEach((button) => (button.disabled = false));
    }
  }
  function render() {
    view.innerHTML =
      (writeReason ? '<p role="status">' + escape(writeReason) + '</p>' : '') +
      '<div class="am-toolbar"><div><h3>责任人清单</h3><p>用于当前账号的自动预警推送，修改后从下次检测生效。</p></div><button class="am-primary" data-add>＋ 新增责任人</button></div><div class="am-owner-guide">基地与品类组合优先，含该基地的全品类负责人。未配置组合时匹配基地及品类负责人。同次检测按接收人去重。</div><search class="am-owner-filters"><label for="am-owner-filter">责任类型<select id="am-owner-filter" name="ownerFilter" data-filter><option value="">全部类型</option><option>基地</option><option>品类</option><option>基地×品类</option><option>分仓</option><option>大区</option><option>省区</option></select></label><label for="am-owner-search">搜索<input id="am-owner-search" name="ownerSearch" data-search type="search" placeholder="范围、姓名或工号"></label><button type="button" data-refresh>刷新</button><button type="button" data-add-defaults hidden>补充内置负责人</button></search><p data-status role="status"></p><div class="am-table am-owner-table"><table><thead><tr><th>责任类型</th><th>责任范围</th><th>责任人</th><th>工号</th><th>操作</th></tr></thead><tbody></tbody></table></div><p data-count class="am-owner-count"></p>';
    view.querySelector('[data-filter]').value = filter;
    enhanceSelect?.(view.querySelector('[data-filter]'), false);
    view.querySelector('[data-search]').value = keyword;
    const rows = () => {
      const selected = owners
        .map((row, index) => ({ row, index }))
        .filter(
          ({ row }) =>
            (!filter || row.type === filter) &&
            (!keyword ||
              [row.scope, row.name, row.employeeNo].some((value) => value.includes(keyword))),
        );
      view.querySelector('tbody').innerHTML =
        selected
          .map(
            ({ row, index }) =>
              '<tr><td>' +
              escape(row.type) +
              '</td><td>' +
              escape(row.scope) +
              '</td><td>' +
              escape(row.name) +
              '</td><td>' +
              escape(row.employeeNo) +
              '</td><td><div class="am-owner-actions"><button data-edit="' +
              index +
              '">修改</button><button data-remove="' +
              index +
              '">删除</button></div></td></tr>',
          )
          .join('') || '<tr><td colspan="5" class="am-empty">暂无匹配的责任关系</td></tr>';
      view.querySelector('[data-count]').textContent =
        '当前 ' + selected.length + ' 条 · 共 ' + owners.length + ' 条责任关系';
      view.querySelectorAll('[data-edit]').forEach((button) => {
        button.disabled = !canWrite;
        button.onclick = () => edit(Number(button.dataset.edit));
      });
      view.querySelectorAll('[data-remove]').forEach((button, position) => {
        button.disabled = !canWrite;
        button.onclick = () => {
          if (busy || !canWrite) return;
          const index = Number(button.dataset.remove);
          const row = owners[index];
          confirmDelete(
            '删除责任关系',
            '确认删除“' +
              row.scope +
              ' · ' +
              row.name +
              '（工号 ' +
              row.employeeNo +
              '）”的责任关系？后续检测将重新匹配接收人。',
            async () => {
              if (!active() || !button.isConnected || owners[index] !== row) return;
              view.querySelector('[data-status]').textContent = '正在删除责任关系…';
              if (await save(owners.filter((_, i) => i !== index))) {
                render();
                view.querySelector('[data-status]').textContent = '责任关系已删除。';
                const remaining = view.querySelectorAll('[data-remove]');
                (
                  remaining[Math.min(position, remaining.length - 1)] ??
                  view.querySelector('[data-search]')
                ).focus();
              } else if (button.isConnected) button.focus();
            },
          );
        };
      });
    };
    view.querySelector('[data-filter]').onchange = (event) => {
      filter = event.target.value;
      rows();
    };
    view.querySelector('[data-search]').oninput = (event) => {
      keyword = event.target.value.trim();
      rows();
    };
    const missing = defaults.filter(
      (row) =>
        !owners.some(
          (owner) =>
            owner.type === row.type &&
            owner.scope === row.scope &&
            owner.employeeNo === row.employeeNo,
        ),
    );
    const addDefaults = view.querySelector('[data-add-defaults]');
    addDefaults.hidden = !canWrite || !missing.length;
    addDefaults.onclick = async () => {
      if (await save([...owners, ...missing])) render();
    };
    view.querySelector('[data-add]').disabled = !canWrite;
    view.querySelector('[data-add]').onclick = () => edit(-1);
    view.querySelector('[data-refresh]').onclick = load;
    rows();
  }
  function edit(index) {
    if (!canWrite) return;
    const row = owners[index];
    view.innerHTML =
      '<div class="am-toolbar"><h3 id="am-owner-heading" tabindex="-1">' +
      (row ? '修改责任关系' : '新增责任关系') +
      '</h3></div><form class="am-owner-form" method="post" aria-labelledby="am-owner-heading"><div><label for="am-owner-type">责任类型</label><select id="am-owner-type" name="type"><option>基地</option><option>品类</option><option>基地×品类</option><option>分仓</option><option>大区</option><option>省区</option></select></div><div data-region><label for="am-region">所属大区</label><select id="am-region" name="region"></select><small data-region-info></small></div><div data-province><label for="am-province">省区</label><select id="am-province" name="province"></select></div><div data-base><label for="am-owner-base">基地</label><select id="am-owner-base" name="base">' +
      bases.map((value) => '<option>' + value + '</option>').join('') +
      '</select></div><div data-category><label for="am-owner-category">品类</label><select id="am-owner-category" name="category">' +
      categories.map((value) => '<option>' + escape(value) + '</option>').join('') +
      '</select></div><div data-branch hidden><label for="am-owner-branch">分仓</label><select id="am-owner-branch" name="branch" required disabled><option value="" disabled selected>请选择分仓</option>' +
      branches.map((value) => '<option>' + escape(value) + '</option>').join('') +
      '</select></div><div class="am-recipient-picker"><label for="am-owner-name">责任人姓名（必填）<input id="am-owner-name" name="name" aria-describedby="am-owner-hint am-owner-status" maxlength="80" required data-people-keyword autocomplete="off" spellcheck="false" placeholder="输入姓名或 GEA 账号搜索"></label><div class="am-recipient-menu" data-people-menu hidden><p data-people-status aria-live="polite"></p><div data-people-results></div><button type="button" data-people-more hidden>加载更多</button></div></div><p id="am-owner-hint" class="am-owner-hint">请从搜索结果中选择责任人，保存时自动核验飞书身份。</p><p id="am-owner-status" data-status role="status" aria-live="polite"></p><footer><button type="button" data-cancel>取消</button><button class="am-primary" type="submit">保存责任关系</button></footer></form>';
    const form = view.querySelector('form');
    form.elements.category.value = '汤圆';
    if (row) {
      form.elements.type.value = row.type;
      form.elements.name.value = row.name;

      if (row.type === '基地') form.elements.base.value = row.scope;
      else if (row.type === '品类') form.elements.category.value = row.scope;
      else if (row.type === '分仓') form.elements.branch.value = row.scope;
      else if (row.objectKey) form.elements.region.dataset.saved = row.objectKey;
      else {
        const parts = row.scope.split(' × ');
        form.elements.base.value = parts[0];
        form.elements.category.value = parts[1];
      }
    }
    const picker = form.querySelector('.am-recipient-picker');
    const hint = document.createElement('div');
    hint.className = 'area-tip';
    hint.setAttribute('role', 'status');
    picker.before(hint);
    const explain = () => {
      const type = form.elements.type.value;
      hint.hidden = !['大区', '省区'].includes(type);
      const target = type === '省区' ? form.elements.province : form.elements.region;
      const icon = document.createElement('span');
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = 'ⓘ';
      const scope = document.createElement('strong');
      scope.textContent =
        (target.value
          ? '仅匹配「' + target.selectedOptions[0].textContent + '」的'
          : '请选择' + type + '，仅匹配该') +
        type +
        '级预警';
      const tip = document.createElement('span');
      tip.append(
        scope,
        type === '省区' ? '不接收所属大区或其他省区的预警。' : '不接收下属省区或其他大区的预警。',
      );
      hint.replaceChildren(icon, tip);
    };
    form.elements.province.addEventListener('change', explain);

    const results = picker.querySelector('[data-people-results]');
    const { name } = form.elements;
    let selectedPerson = row && { name: row.name, employeeNo: row.employeeNo };
    name.addEventListener('input', () => {
      selectedPerson = undefined;
      form.querySelector('[data-status]').textContent = '';
    });
    const { resetSearch } = bindPeopleSearch(
      picker,
      api,
      (people) => {
        results.replaceChildren();
        for (const person of people) {
          const option = document.createElement('button');
          option.type = 'button';
          option.textContent = [person.realname, person.username, person.orgCodeTxt]
            .filter(Boolean)
            .join(' · ');
          option.onclick = () => {
            if (busy) return;
            selectedPerson = { name: person.realname.trim(), employeeNo: person.username };
            name.value = selectedPerson.name;
            name.removeAttribute('aria-invalid');
            form.querySelector('[data-status]').textContent = '';
            resetSearch();
            name.focus();
          };
          results.append(option);
        }
      },
      {
        accept: (person) => person.realname.trim() && /^\d{5,20}$/.test(person.username),
        selectFirstOnEnter: false,
      },
    );
    const selects = [...form.querySelectorAll('select')].map((select) =>
      enhanceSelect?.(select, false),
    );
    const sync = () => {
      const type = form.elements.type.value;
      form.classList.toggle('has-province', type === '省区');
      const local = type === '大区' || type === '省区';
      view.querySelector('[data-region]').hidden = !local;
      view.querySelector('[data-province]').hidden = type !== '省区';
      const area = form.elements.region,
        province = form.elements.province;
      const saved = regions.find((r) => r.id === area.dataset.saved && r.type === type);
      const selected = area.value || saved?.parent || saved?.id || '';
      area.replaceChildren(
        new Option('请选择大区', ''),
        ...regions.filter((r) => r.type === '大区').map((r) => new Option(r.name, r.id)),
      );
      area.value = selected;
      const children = regions.filter((r) => r.type === '省区' && r.parent === selected);
      province.replaceChildren(
        new Option('请选择省区', ''),
        ...children.map((r) => new Option(r.label, r.id)),
      );
      province.value = saved?.id || '';
      delete area.dataset.saved;
      area.disabled = !local || !regions.length;
      province.disabled = type !== '省区' || !children.length;
      view.querySelector('[data-region-info]').textContent =
        regionError ||
        (!regions.length
          ? '暂无授权组织'
          : type === '省区' && selected && !children.length
            ? '该大区下暂无可选省区'
            : '');
      view.querySelector('[data-base]').hidden = local || type === '品类' || type === '分仓';
      view.querySelector('[data-category]').hidden = local || type === '基地' || type === '分仓';
      view.querySelector('[data-branch]').hidden = type !== '分仓';
      form.elements.branch.disabled = type !== '分仓';
      explain();
      selects.forEach((picker) => picker?.sync());
    };
    form.elements.region.onchange = sync;
    form.elements.type.onchange = () => {
      form.elements.region.value = '';
      form.elements.branch.value = '';
      form.elements.base.selectedIndex = 0;
      if (!['品类', '基地×品类'].includes(form.elements.type.value))
        form.elements.category.value = '汤圆';
      sync();
    };
    sync();
    const finish = () => {
      render();
      view.querySelector('[data-add]')?.focus();
    };
    view.querySelector('[data-cancel]').onclick = finish;
    form.querySelectorAll('input').forEach((input) => {
      const validate = () => input.setAttribute('aria-invalid', String(!input.validity.valid));
      input.addEventListener('blur', validate);
      input.addEventListener('input', () => {
        if (input.hasAttribute('aria-invalid')) validate();
      });
      input.addEventListener('invalid', validate);
    });
    view.querySelector('h3').focus();
    const submit = async (event) => {
      event.preventDefault();
      if (busy || !form.reportValidity()) return;
      if (!selectedPerson || selectedPerson.name !== name.value.trim()) {
        view.querySelector('[data-status]').textContent = '请从搜索结果中选择责任人。';
        name.setAttribute('aria-invalid', 'true');
        name.focus();
        return;
      }
      resetSearch();
      const type = form.elements.type.value;
      if (type === '分仓' && !form.elements.branch.value) {
        view.querySelector('[data-status]').textContent = '请选择分仓。';
        selects.at(-1)?.trigger.focus();
        return;
      }
      const regional = type === '大区' || type === '省区';
      const org = regions.find(
        (r) =>
          r.type === type &&
          r.id === (type === '大区' ? form.elements.region.value : form.elements.province.value),
      );
      if (regional && !org) {
        view.querySelector('[data-status]').textContent = '请选择有效的责任组织';
        return;
      }
      const value = {
        type,
        ...(org ? { objectKey: org.id } : {}),
        scope: org
          ? org.name
          : type === '基地'
            ? form.elements.base.value
            : type === '品类'
              ? form.elements.category.value
              : type === '分仓'
                ? form.elements.branch.value
                : form.elements.base.value + ' × ' + form.elements.category.value,
        ...selectedPerson,
      };
      const next = owners.slice();
      if (index < 0) next.push(value);
      else next[index] = value;
      view.querySelector('[data-status]').textContent = '正在核验并保存…';
      if (await save(next)) finish();
    };
    form.onsubmit = submit;
    form.querySelector('[type="submit"]').onclick = submit;
  }
  await load();
}
