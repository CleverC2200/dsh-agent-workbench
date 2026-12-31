const PROTOCOL = 'dsh-workbench-view-v1';
export function createPageViewState(page) {
  const sessionPage = [
    'gea-regional-plan',
    'plan-region-category',
    'plan-category-production',
    'inventory-qll',
    'inventory-fc',
    'inventory-aqkc',
    'inventory-dealer',
    'inventory-customer',
    'inventory-orderworkbench',
    'inventory-orderfulfillment',
    'inventory-personal',
    'inventory-apsplan',
    'inventory-dms',
  ].includes(page);

  let state = { version: 1 };
  let binding,
    dirty = false;
  let evaluationStorage = false;
  let nextRequest = 0;
  const pendingEvaluations = new Map();
  let draftSave;
  const finishDraftSave = (error) => {
    const pending = draftSave;
    if (!pending) return;
    draftSave = undefined;
    clearTimeout(pending.timer);
    if (error) pending.reject(error);
    else {
      binding.draftReceipt = pending.id;
      state = { ...state, localDrafts: pending.localDrafts };
      pending.resolve();
    }
  };
  const releaseEvaluations = () => {
    finishDraftSave(Error('页面连接已切换，请核对本地版本。'));
    for (const { reject } of pendingEvaluations.values())
      reject(new DOMException('页面连接已切换', 'AbortError'));
    pendingEvaluations.clear();
  };
  const listeners = new Set();
  const releasedChannels = new Set();
  const send = () => {
    if (binding && !draftSave)
      window.parent.postMessage(
        { protocol: PROTOCOL, type: 'save', page, version: 1, ...binding, state },
        '*',
      );
  };
  const ready = () =>
    window.parent.postMessage({ protocol: PROTOCOL, type: 'ready', page, version: 1 }, '*');
  const receive = (event) => {
    const value = event.data;
    if (
      event.source !== window.parent ||
      value?.protocol !== PROTOCOL ||
      value.page !== page ||
      value.version !== 1
    )
      return;
    if (value.type === 'request-ready') {
      ready();
      return;
    }
    if (value.type === 'evaluation-storage-reply') {
      if (!binding || binding.channel !== value.channel || binding.generation !== value.generation)
        return;
      const pending = pendingEvaluations.get(value.requestId);
      if (pending) {
        pendingEvaluations.delete(value.requestId);
        if (value.error) pending.reject(Error('本地评估结果不可用'));
        else pending.resolve(value.value);
      }
      return;
    }
    if (
      value.type === 'draft-saved' ||
      (value.type === 'rejected' && value.draftRequest !== undefined)
    ) {
      if (
        !binding ||
        binding.channel !== value.channel ||
        binding.generation !== value.generation ||
        !draftSave ||
        draftSave.id !== value.draftRequest
      )
        return;
      finishDraftSave(
        value.type === 'draft-saved'
          ? null
          : Error(
              value.error === 'MPS_DRAFT_CONFLICT'
                ? '该版本已在其他页面更新，请核对后重新打开。'
                : '工作台未能保存本地草稿，调整已保留，请重试。',
            ),
      );
      return;
    }
    if (value.type === 'rejected') {
      if (binding?.channel === value.channel && binding.generation === value.generation)
        for (const listener of listeners) listener(state, 'rejected');
      return;
    }
    if (value.type === 'released') {
      releasedChannels.add(value.channel);
      if (binding?.channel === value.channel) {
        binding = undefined;
        evaluationStorage = false;
        releaseEvaluations();
        if (sessionPage) {
          dirty = false;
          state = { version: 1 };
          for (const listener of listeners) listener(state, 'released');
        }
      }
      return;
    }
    if (
      value.type !== 'restore' ||
      typeof value.channel !== 'string' ||
      !Number.isSafeInteger(value.generation) ||
      value.generation < 0 ||
      releasedChannels.has(value.channel) ||
      (binding?.channel === value.channel && value.generation < binding.generation)
    )
      return;
    if (binding?.channel !== value.channel || binding.generation !== value.generation)
      releaseEvaluations();
    binding = { channel: value.channel, generation: value.generation };
    if (page === 'plan-category-production' && Number.isSafeInteger(value.draftReceipt))
      binding.draftReceipt = value.draftReceipt;
    evaluationStorage = value.evaluationStorage === true;
    state = dirty ? { ...value.state, ...state } : { ...value.state, version: 1 };
    dirty = false;
    for (const listener of listeners) listener(state, 'restore');
    send();
  };
  window.addEventListener('message', receive);
  window.addEventListener(
    'pagehide',
    () => {
      binding = undefined;
      evaluationStorage = false;
      releaseEvaluations();
      window.removeEventListener('message', receive);
      listeners.clear();
    },
    { once: true },
  );
  ready();
  return {
    get: () => state,
    commitMpsDrafts: (localDrafts) =>
      new Promise((resolve, reject) => {
        if (!binding || page !== 'plan-category-production' || !evaluationStorage || draftSave) {
          reject(Error('本地版本尚未就绪，请稍后再保存。'));
          return;
        }
        const id = ++nextRequest;
        const timer = setTimeout(
          () => finishDraftSave(Error('未收到保存结果，请核对本地版本后再试。')),
          10000,
        );
        draftSave = { id, localDrafts, timer, resolve, reject };
        try {
          window.parent.postMessage(
            {
              protocol: PROTOCOL,
              type: 'save',
              page,
              version: 1,
              ...binding,
              draftRequest: id,
              state: { ...state, localDrafts },
            },
            '*',
          );
        } catch {
          finishDraftSave(Error('保存请求失败，调整已保留，请重试。'));
        }
      }),
    hasEvaluationStorage: () => evaluationStorage,
    evaluationRequest: (request) =>
      new Promise((resolve, reject) => {
        if (!binding || !evaluationStorage) {
          reject(Error('本地评估结果存储尚未连接'));
          return;
        }
        const requestId = ++nextRequest;
        pendingEvaluations.set(requestId, { resolve, reject });
        window.parent.postMessage(
          {
            protocol: PROTOCOL,
            type: 'evaluation-storage',
            page,
            version: 1,
            ...binding,
            requestId,
            request,
          },
          '*',
        );
      }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    update: (changes) => {
      state = { ...state, ...changes, version: 1 };
      if (binding || !sessionPage) dirty = true;
      send();
    },
  };
}

export function usePageViewField(
  react,
  view,
  key,
  initial,
  encode = (value) => value,
  decode = (value) => value,
) {
  const fallback = react.useRef({ initial, initialized: false, value: undefined });
  const defaultValue = () => {
    if (!fallback.current.initialized) {
      fallback.current.value =
        typeof fallback.current.initial === 'function'
          ? fallback.current.initial()
          : fallback.current.initial;
      fallback.current.initialized = true;
    }
    return fallback.current.value;
  };
  const [value, set] = react.useState(() =>
    Object.hasOwn(view.get(), key) ? decode(view.get()[key]) : defaultValue(),
  );
  const current = react.useRef(value),
    encoder = react.useRef(encode),
    decoder = react.useRef(decode);
  current.current = value;
  encoder.current = encode;
  decoder.current = decode;
  react.useEffect(() => {
    const apply = (snapshot) => {
      const next = Object.hasOwn(snapshot, key) ? decoder.current(snapshot[key]) : defaultValue();
      current.current = next;
      set(next);
    };
    const stop = view.subscribe(apply);
    apply(view.get());
    return stop;
  }, [view, key]);
  return [
    value,
    react.useCallback(
      (next) => {
        const result = typeof next === 'function' ? next(current.current) : next;
        current.current = result;
        set(result);
        view.update({ [key]: encoder.current(result) });
      },
      [view, key],
    ),
  ];
}
