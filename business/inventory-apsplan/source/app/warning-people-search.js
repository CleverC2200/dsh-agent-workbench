export function bindPeopleSearch(
  picker,
  api,
  render,
  { accept = () => true, selectFirstOnEnter = true } = {},
) {
  const keyword = picker.querySelector('[data-people-keyword]');
  const status = picker.querySelector('[data-people-status]');
  const results = picker.querySelector('[data-people-results]');
  const menu = picker.querySelector('[data-people-menu]');
  const more = picker.querySelector('[data-people-more]');
  let people = [],
    page = 0,
    sequence = 0,
    timer;

  function drawResults() {
    render(people);
  }

  function resetSearch() {
    clearTimeout(timer);
    timer = undefined;
    sequence++;
    people = [];
    page = 0;
    results.replaceChildren();
    more.hidden = true;
    menu.hidden = true;
    status.textContent = '';
  }

  async function search(nextPage) {
    timer = undefined;
    if (!picker.isConnected) return;
    const current = ++sequence;
    menu.hidden = !picker.contains(document.activeElement);
    status.textContent = '正在查询内部人员…';
    const previousCount = people.length;
    if (document.activeElement === more) keyword.focus({ preventScroll: true });
    more.disabled = true;
    try {
      const response = await api({
        op: 'people',
        keyword: keyword.value.trim(),
        pageNo: nextPage,
        pageSize: 10,
      });
      if (current !== sequence || !picker.isConnected) return;
      for (const person of response.people) {
        if (accept(person) && !people.some((item) => item.username === person.username))
          people.push(person);
      }
      page = nextPage;
      drawResults();
      if (nextPage > 1 && document.activeElement === keyword && !menu.hidden)
        results.querySelectorAll('button')[previousCount]?.focus();
      more.hidden = !response.hasMore;
      status.textContent = people.length ? '' : '没有匹配的内部人员';
    } catch (error) {
      if (current === sequence && picker.isConnected)
        status.textContent = error.message || '人员查询失败，请重新输入';
    } finally {
      if (current === sequence) more.disabled = false;
    }
  }

  function queueSearch(event) {
    resetSearch();
    if (event?.isComposing || !keyword.value.trim()) return;
    timer = setTimeout(() => void search(1), 280);
  }

  keyword.addEventListener('input', queueSearch);
  keyword.addEventListener('compositionend', queueSearch);
  keyword.addEventListener('focus', () => {
    if (keyword.value.trim() && (people.length || status.textContent)) menu.hidden = false;
  });
  picker.addEventListener('focusout', (event) => {
    if (!picker.contains(event.relatedTarget)) menu.hidden = true;
  });
  picker.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.stopPropagation();
      if (event.target === keyword) {
        event.preventDefault();
        const first = results.querySelector('button:not([disabled])');
        if (first && !menu.hidden) {
          if (selectFirstOnEnter) first.click();
          else first.focus();
        }
      }
    }
    if (event.key === 'ArrowDown' && event.target === keyword && !menu.hidden) {
      event.preventDefault();
      results.querySelector('button:not([disabled])')?.focus();
    }
    if (event.key === 'Escape' && (!menu.hidden || timer)) {
      event.preventDefault();
      event.stopPropagation();
      keyword.focus();
      resetSearch();
    }
  });
  more.onclick = () => void search(page + 1);
  return { resetSearch, drawResults };
}
