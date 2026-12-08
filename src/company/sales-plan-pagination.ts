import { useState } from 'react';

export function useSalesPlanPage<Row>(rows: readonly Row[], query = '') {
  const [pageSize, setPageSize] = useState(10);
  const [selection, setSelection] = useState({ query, page: 1 });
  const sameQuery = selection.query === query;
  const page = sameQuery
    ? Math.min(selection.page, Math.max(1, Math.ceil(rows.length / pageSize)))
    : 1;
  if (!sameQuery || page !== selection.page) setSelection({ query, page });

  const start = (page - 1) * pageSize;
  return {
    pageRows: rows.slice(start, start + pageSize),
    pagination: {
      totalCount: rows.length,
      page,
      pageSize,
      loading: false,
      onPageChange: (next: number) => setSelection({ query, page: next }),
      onPageSizeChange: (size: number) => {
        setPageSize(size);
        setSelection({ query, page: 1 });
      },
    },
  };
}
