export function scopeOptions(kind, rows) {
  if (!Array.isArray(rows)) throw Error('预警范围目录不可用');
  const index = new Map();
  const add = (type, code, label, parent) => {
    const id = String(code ?? '').trim(),
      name = String(label ?? '').trim();
    if (!id || !name || id === '全部') return;
    const key = JSON.stringify([type, id]);
    const option = {
      type,
      id,
      label: name,
      name: parent ? parent.name + ' / ' + name : name,
      ...(parent ? { parent: parent.id } : {}),
    };
    if (index.has(key) && JSON.stringify(index.get(key)) !== JSON.stringify(option))
      throw Error('组织编码存在多种归属，请核实组织目录');
    index.set(key, option);
    return option;
  };
  for (const row of rows) {
    if (kind === 'region') {
      const parent = add('大区', row.region_id, row.region_name);
      if (parent) add('省区', row.province_id, row.province_name, parent);
    } else if (kind === 'product') {
      add('基地', row.base, row.base);
      add('品类', row.category, row.category);
    } else if (kind === 'branch') add('分仓', row.branch_id, row.branch_name);
    else throw Error('未知预警范围');
  }
  return [...index.values()];
}

export function validBinding(config, username) {
  return Boolean(
    config?.mapped === true &&
    config.enabled !== false &&
    config.transport === 'shared-feishu-app' &&
    config.receiveIdType === 'gea' &&
    typeof config.receiveId === 'string' &&
    config.receiveId.trim() &&
    config.receiveId === username &&
    typeof config.recipientName === 'string' &&
    config.recipientName.trim(),
  );
}

export async function regionalDeliveries(task, runId, rows, routes, specified, authorize) {
  const eligible = new Map(),
    issues = [],
    matches = [];
  for (const row of rows) {
    const people = new Map();
    for (const [source, list] of [
      ['负责人', routes?.get(row.objectKey) ?? []],
      ['指定', specified],
    ]) {
      for (const person of list) {
        const key = JSON.stringify([
          person.transport,
          person.credentialProfile ?? 'default',
          person.receiveIdType,
          person.receiveId,
        ]);
        if (!people.has(key)) people.set(key, { person, sources: new Set() });
        people.get(key).sources.add(source);
      }
    }
    const granted = [],
      recipients = [];
    for (const { person, sources } of people.values()) {
      let allowed = false;
      let reason =
        typeof authorize === 'function' ? '接收授权未通过' : '尚未接入接收人数据权限核验';
      try {
        allowed =
          Boolean(row.objectKey && person.receiveId) &&
          (await authorize?.({
            task,
            runId,
            recipient: person,
            objectKey: row.objectKey,
            objectName: row.objectName,
          })) === true;
      } catch {
        reason = '接收权限核验服务不可用';
      }
      if (allowed) granted.push(person);
      else issues.push(row.objectName + '：' + person.recipientName + ' ' + reason + '，未推送');
      recipients.push({
        account: person.receiveId,
        name: person.recipientName,
        sources: [...sources],
        allowed,
      });
    }
    eligible.set(row.objectKey, granted);
    matches.push({ objectKey: row.objectKey, objectName: row.objectName, recipients });
  }
  return { eligible, issues, matches };
}

export async function verifyRegionalBatch(
  task,
  job,
  entries,
  recipient,
  options,
  owners,
  explicit,
  authorize,
) {
  for (const { event } of entries) {
    const org = options.find((o) => o.type === task.scope && o.id === event.objectKey);
    if (
      !org ||
      event.monitorId !== task.id ||
      event.metricName !== task.metric ||
      event.scopeType !== task.scope ||
      ![org.name, org.label].includes(event.scope)
    )
      throw Error('组织或指标已变更，未推送');
    if (
      !explicit &&
      !owners.some(
        (o) =>
          o.type === task.scope &&
          o.objectKey === org.id &&
          o.scope === org.name &&
          o.employeeNo === job.receiveId &&
          o.name === recipient.recipientName,
      )
    )
      throw Error('负责人关系已变更，未推送');
    if (
      typeof authorize !== 'function' ||
      (await authorize({
        task,
        runId: job.runId,
        recipient,
        objectKey: org.id,
        objectName: event.scope,
      })) !== true
    )
      throw Error('发送前接收权限核验未通过，未推送');
  }
}
