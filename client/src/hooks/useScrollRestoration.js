import { useLayoutEffect, useRef } from 'react';

const positions = new Map();
export function useScrollRestoration(key) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const target = positions.get(key) || 0;
    let restoring = target > 0;
    let lastPosition = target;
    let observer = null;
    let mutation = null;
    let timer = null;
    const stop = () => {
      restoring = false;
      observer?.disconnect();
      observer = null;
      mutation?.disconnect();
      mutation = null;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const restore = () => {
      if (!restoring) return;
      node.scrollTop = target;
      if (node.scrollHeight >= target + node.clientHeight) stop();
    };
    if (target > 0) {
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(restore);
        // Views replace their skeleton after loading, so observe the main element
        // and any subsequently inserted children.
        observer.observe(node);
      }
      if (typeof MutationObserver !== 'undefined') {
        mutation = new MutationObserver(restore);
        mutation.observe(node, { childList: true, subtree: true });
      }
      timer = setTimeout(stop, 5000);
      restore();
    } else {
      node.scrollTop = 0;
    }
    const remember = () => {
      if (!restoring) lastPosition = node.scrollTop;
    };
    node.addEventListener('scroll', remember, { passive: true });
    node.addEventListener('wheel', stop, { passive: true });
    node.addEventListener('touchstart', stop, { passive: true });
    return () => {
      positions.set(key, lastPosition);
      stop();
      node.removeEventListener('scroll', remember);
      node.removeEventListener('wheel', stop);
      node.removeEventListener('touchstart', stop);
    };
  }, [key]);
  return ref;
}
