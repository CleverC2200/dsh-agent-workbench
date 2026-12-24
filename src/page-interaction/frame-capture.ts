import { PAGE_INTERACTION } from './reference.ts';

const bindings = new WeakMap<HTMLIFrameElement, { channel: string; owner: string }>();
export function bindCapture(frame: HTMLIFrameElement, channel: string, owner: string) {
  const binding = { channel, owner };
  bindings.set(frame, binding);
  return () => {
    if (bindings.get(frame) === binding) bindings.delete(frame);
  };
}

export async function captureFrame(frame: HTMLIFrameElement, owner: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const binding = bindings.get(frame);
  const target = frame.contentWindow;
  if (
    !target ||
    !binding ||
    binding.owner !== owner ||
    !frame.isConnected ||
    frame.getClientRects().length === 0
  )
    throw Error('PAGE_NOT_BOUND');
  const { port1, port2 } = new MessageChannel();
  const { promise, resolve, reject } = Promise.withResolvers<unknown>();
  const cancel = () => reject(Error('PAGE_CAPTURE_CANCELLED'));
  try {
    signal.addEventListener('abort', cancel, { once: true });
    port1.onmessage = ({ data }) => {
      if (bindings.get(frame) !== binding || !frame.isConnected || signal.aborted) return cancel();
      if (data?.error) return reject(Error('PAGE_CAPTURE_NOT_READY'));
      resolve(data?.snapshot);
    };
    target.postMessage(
      { protocol: PAGE_INTERACTION, type: 'capture', channel: binding.channel },
      '*',
      [port2],
    );
    port1.addEventListener('close', cancel, { once: true });
    return await promise;
  } finally {
    signal.removeEventListener('abort', cancel);
    port1.close();
    port2.close();
  }
}
