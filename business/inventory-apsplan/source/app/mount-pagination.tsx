import { createRoot } from 'react-dom/client';
import { PlanPagination } from '../../../shared/plan-pagination';
import type { ComponentProps } from 'react';

export function mountPagination(
  container: HTMLElement,
  props: ComponentProps<typeof PlanPagination>,
) {
  const root = createRoot(container);
  root.render(<PlanPagination {...props} />);
  return () => root.unmount();
}
