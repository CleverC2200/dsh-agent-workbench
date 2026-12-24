import React from 'react';
import { createRoot } from 'react-dom/client';
import { MetricHistory } from './role-history.jsx';
export function openWarningDetail(event, context, onAnalyze, onCloseEvent) {
  const host = document.createElement('div');
  const previous = document.activeElement;
  document.body.append(host);
  const root = createRoot(host);
  const close = () => {
    if (!host.isConnected) return;
    root.unmount();
    host.remove();
    previous?.focus();
  };
  root.render(
    React.createElement(MetricHistory, { event, context, onAnalyze, onCloseEvent, close }),
  );
}
