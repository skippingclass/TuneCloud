import { useCallback, useEffect, useRef, useState } from 'react';
import { api, onAuthChanged } from '../api.js';
import { toast } from '../components/layout/Toast.jsx';

let storeState = {
  scanning: false,
  progress: null,
  connectionLost: false,
};

const stateListeners = new Set();
const completeRefSubscribers = new Set();
let enabledCount = 0;
let pollTimer = null;
let pollController = null;
let wasScanning = false;
let notifyOnFinish = false;
let starting = false;

function emitState() {
  const snapshot = storeState;
  stateListeners.forEach((listener) => {
    try {
      listener(snapshot);
    } catch {}
  });
}

function updateState(patch) {
  const next = { ...storeState, ...patch };
  if (
    next.scanning === storeState.scanning &&
    next.progress === storeState.progress &&
    next.connectionLost === storeState.connectionLost
  ) {
    return;
  }
  storeState = next;
  emitState();
}

function stopPolling() {
  if (pollTimer != null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (pollController) {
    pollController.abort();
    pollController = null;
  }
}

function notifyScanComplete() {
  const uniqueCallbacks = new Set();
  completeRefSubscribers.forEach((ref) => {
    if (typeof ref.current === 'function') {
      uniqueCallbacks.add(ref.current);
    }
  });
  uniqueCallbacks.forEach((fn) => {
    try {
      fn();
    } catch {}
  });
}

async function poll() {
  if (enabledCount <= 0) return;
  stopPolling();
  const controller = new AbortController();
  pollController = controller;
  try {
    const status = await api.scanStatus({ signal: controller.signal });
    if (enabledCount <= 0 || controller.signal.aborted) return;
    if (status?.isScanning) {
      wasScanning = true;
      updateState({
        connectionLost: false,
        scanning: status.progress?.full ? 'full' : 'incremental',
        progress: status.progress || null,
      });
      pollTimer = setTimeout(poll, 1200);
    } else {
      updateState({
        connectionLost: false,
        scanning: false,
        progress: null,
      });
      if (wasScanning) {
        wasScanning = false;
        if (status?.progress?.phase === 'error' && notifyOnFinish) {
          toast(`Scan failed: ${status.progress.error}`, 'error');
        } else if (status?.progress?.phase !== 'error') {
          const result = status?.lastResult || {};
          if (notifyOnFinish) {
            toast(
              `Scan complete: ${result.processed || 0} tracks, ${result.covers || 0} covers in ${result.durationSeconds || 0}s`,
              'success',
            );
          }
          notifyScanComplete();
        }
        notifyOnFinish = false;
      }
    }
  } catch {
    if (enabledCount <= 0 || controller.signal.aborted) return;
    updateState({ connectionLost: true });
    pollTimer = setTimeout(poll, 3000);
  }
}

async function triggerScan({ full = false, reextractCovers = false } = {}) {
  if (wasScanning || starting) return;
  starting = true;
  stopPolling();
  updateState({
    scanning: full ? 'full' : 'incremental',
    progress: { phase: 'starting' },
  });
  try {
    await api.scan({ full, reextractCovers });
    wasScanning = true;
    notifyOnFinish = true;
    if (enabledCount > 0) {
      pollTimer = setTimeout(poll, 800);
    }
  } catch (err) {
    updateState({
      scanning: false,
      progress: null,
    });
    toast(`Could not start scan: ${err?.message || 'Unknown error'}`, 'error');
    if (enabledCount > 0) {
      pollTimer = setTimeout(poll, 1500);
    }
  } finally {
    starting = false;
  }
}

export function resetLibraryScanStore() {
  stopPolling();
  wasScanning = false;
  notifyOnFinish = false;
  starting = false;
  storeState = { scanning: false, progress: null, connectionLost: false };
  emitState();
}

onAuthChanged((nextToken) => {
  resetLibraryScanStore();
  if (nextToken && enabledCount > 0) {
    poll();
  }
});

export function useLibraryScan(onScanComplete, { enabled = true } = {}) {
  const [state, setState] = useState(storeState);
  const completeRef = useRef(onScanComplete);
  completeRef.current = onScanComplete;

  useEffect(() => {
    stateListeners.add(setState);
    completeRefSubscribers.add(completeRef);
    setState(storeState);

    if (enabled) {
      enabledCount += 1;
      if (enabledCount === 1 && !starting && !pollController && pollTimer == null) {
        poll();
      }
    }

    return () => {
      stateListeners.delete(setState);
      completeRefSubscribers.delete(completeRef);
      if (enabled) {
        enabledCount = Math.max(0, enabledCount - 1);
        if (enabledCount === 0) {
          stopPolling();
        }
      }
    };
  }, [enabled]);

  const startScan = useCallback((opts) => triggerScan(opts), []);

  return {
    scanning: state.scanning,
    progress: state.progress,
    connectionLost: state.connectionLost,
    startScan,
  };
}
