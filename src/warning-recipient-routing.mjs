export const baseOwners = Object.freeze({
  华东: true,
  华南: true,
  西南: true,
  遂平: true,
  郑州: true,
});
const categoryOwners = Object.freeze({
  汤圆: true,
  饺子: true,
  调理肉制品: true,
  面点: true,
  休闲: true,
  馄饨: true,
  饼类: true,
  火锅: true,
  其余: true,
});

const allCategories = '全品类';
export const ownerCategories = Object.freeze([allCategories, ...Object.keys(categoryOwners)]);

const branchOwnerGroups = [
  ['成变桃', '10000419', ['北京五环分仓', '沈阳分仓', '哈尔滨分仓', '济南分仓', '乌鲁木齐分仓']],
  ['徐珂', '10000274', ['沈阳分仓', '哈尔滨分仓']],
  ['邓荣超', '10000377', ['乌鲁木齐分仓']],
  ['任娟', '10004612', ['北京五环分仓']],
  ['吕浩强', '10003107', ['济南分仓', '郑州DC仓']],
  ['薛奎', '10000902', ['武汉分仓', '长沙分仓', '南昌分仓']],
  ['刘贤', '10002931', ['长沙分仓', '南昌分仓']],
  ['张鑫', '10000280', ['南京分仓', '上海分仓', '杭州分仓']],
  ['司平', '10000430', ['上海分仓']],
  ['何莉英', '10000633', ['杭州分仓']],
  ['刘苏醇', '10003901', ['广东分仓']],
  ['彭红', '10000322', ['昆明分仓', '贵阳分仓', '重庆前置仓']],
  ['陈世超', '10005980', ['重庆前置仓']],
  ['张华洪', '10001165', ['昆明分仓', '贵阳分仓']],
];

export const branchOwners = Object.freeze(
  Object.fromEntries(
    [...branchOwnerGroups.flatMap(([, , scopes]) => scopes), '成都分仓', '郑州配送中心'].map(
      (scope) => [scope, true],
    ),
  ),
);
const warehouseCodes = Object.freeze({
  Y204: '上海分仓',
  N416: '武汉分仓',
  N417: '郑州配送中心',
  N436: '郑州DC仓',
  A221: '重庆前置仓',
  A170: '成都分仓',
});
const warehouseNames = Object.freeze({
  上海配送中心: '上海分仓',
  武汉配送中心: '武汉分仓',
});

export function warningOwnerDirectory() {
  return [
    ['基地', '华东', '费惠琴', '10000292'],
    ['基地', '华南', '佘云锋', '10000875'],
    ['基地', '西南', '陈蓉', '10000282'],
    ['基地', '遂平', '张龙', '10008573'],
    ['基地', '郑州', '姬亚杰', '10000667'],
    ['基地', '郑州', '张慧丽', '10008732'],
    ['品类', '汤圆', '顾静苏', '10000182'],
    ['品类', '饺子', '孙静玉', '10001749'],
    ['品类', '调理肉制品', '常淑红', '10002621'],
    ['品类', '面点', '李晓林', '10001613'],
    ['品类', '休闲', '常淑红', '10002621'],
    ['品类', '馄饨', '李晓林', '10001613'],
    ['品类', '饼类', '王娅琳', '10007257'],
    ['品类', '火锅', '王娅琳', '10007257'],
    ['品类', '其余', '宫双丽', '10000620'],
    ...branchOwnerGroups.flatMap(([name, employeeNo, scopes]) =>
      scopes.map((scope) => ['分仓', scope, name, employeeNo]),
    ),
  ].map(([type, scope, name, employeeNo]) => ({ type, scope, name, employeeNo }));
}

export function matchWarningOwners(scope, objectName, directory = [], objectKey) {
  const normalizedName = String(objectName ?? '')
    .normalize('NFKC')
    .replace(/\([A-Za-z0-9]+\)/g, '')
    .trim();
  const composite = /^(品类[×*]基地|基地[×*]品类)$/.test(scope);
  const separated = normalizedName.split(/[×*|/·｜-]/).map((part) => part.trim());
  const parts = composite && separated.length === 1 ? normalizedName.split(/\s+/) : separated;
  const bases = parts
    .map((part) => part.replace(/基地$/, ''))
    .filter((part) => Object.hasOwn(baseOwners, part));
  const categories = parts
    .map((part) => ({ 水饺: '饺子', 火锅料: '火锅' })[part] ?? part)
    .filter((part) => Object.hasOwn(categoryOwners, part));
  const categoryMatch = (row) =>
    row.type === '品类' && (row.scope === categories[0] || row.scope === allCategories);
  let matches = [];
  if ((scope === '大区' || scope === '省区') && typeof objectKey === 'string' && objectKey.trim())
    matches = directory.filter((row) => row.type === scope && row.objectKey === objectKey);

  if (scope === '基地' && parts.length === 1 && bases.length === 1)
    matches = directory.filter((row) => row.type === '基地' && row.scope === bases[0]);
  if (scope === '品类' && parts.length === 1 && categories.length === 1)
    matches = directory.filter(categoryMatch);
  if (scope === '分仓') {
    const warehouseName = normalizedName.toUpperCase();
    const warehouseCode = String(objectKey ?? '')
      .trim()
      .toUpperCase();
    if (warehouseCode === 'ALL-BRANCH-SUM') return [];
    const branch =
      (Object.hasOwn(warehouseCodes, warehouseCode) && warehouseCodes[warehouseCode]) ||
      (Object.hasOwn(warehouseCodes, warehouseName) && warehouseCodes[warehouseName]) ||
      (Object.hasOwn(warehouseNames, warehouseName) && warehouseNames[warehouseName]) ||
      Object.keys(branchOwners).find(
        (name) =>
          name.toUpperCase() === warehouseName ||
          name.replace(/分仓$/, '').toUpperCase() === warehouseName,
      );
    matches = directory.filter((row) => row.type === '分仓' && row.scope === branch);
  }
  if (composite && parts.length === 2 && bases.length === 1 && categories.length === 1) {
    matches = directory.filter(
      (row) =>
        row.type === '基地×品类' &&
        (row.scope === bases[0] + ' × ' + categories[0] ||
          row.scope === bases[0] + ' × ' + allCategories),
    );
    if (!matches.length)
      matches = directory.filter(
        (row) => (row.type === '基地' && row.scope === bases[0]) || categoryMatch(row),
      );
  }
  return [...new Set(matches.map((row) => 'gea:' + row.employeeNo))];
}

export async function resolveWarningRoutes(rows, scope, lookup, directory = []) {
  const matched = rows.map((row) => ({
    row,
    accounts: matchWarningOwners(scope, row.objectName, directory, row.objectKey),
  }));
  const accounts = [...new Set(matched.flatMap((item) => item.accounts))];
  const identities = new Map();
  let index = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, accounts.length) }, async () => {
      while (index < accounts.length) {
        const account = accounts[index++];
        try {
          identities.set(account, await lookup(account));
        } catch {
          identities.set(account, null);
        }
      }
    }),
  );
  const routes = new Map(),
    unresolved = [];
  for (const { row, accounts: selected } of matched) {
    if (!selected.length) {
      if (row.status !== '健康') unresolved.push(row.objectName + '：未匹配负责人');
      continue;
    }
    const recipients = selected.map((account) => identities.get(account));
    routes.set(row.objectKey, [
      ...new Map(
        recipients
          .filter(Boolean)
          .map((recipient) => [
            JSON.stringify([
              recipient.transport,
              recipient.credentialProfile ?? 'default',
              recipient.receiveIdType,
              recipient.receiveId,
            ]),
            recipient,
          ]),
      ).values(),
    ]);
    if (recipients.some((recipient) => !recipient))
      unresolved.push(row.objectName + '：部分或全部飞书账号不可用');
  }
  return { routes, unresolved };
}
