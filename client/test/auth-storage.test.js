import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDOM } from './setup.js';
import {
  AUTH_EXPIRED_EVENT,
  setAuthToken,
  getAuthToken,
  onAuthExpired,
  onAuthChanged,
} from '../src/api.js';

function dispatchStorageEvent({ key, newValue, oldValue = null }) {
  if (typeof StorageEvent === 'function') {
    window.dispatchEvent(new StorageEvent('storage', { key, newValue, oldValue }));
  } else {
    window.dispatchEvent({ type: 'storage', key, newValue, oldValue });
  }
}

test('BUG-02: storage logout in another tab emits authExpired once and clears token', () => {
  createTestDOM();
  setAuthToken('session-token-1');

  const expiredEvents = [];
  const changedValues = [];
  const unsubExpired = onAuthExpired((ev) => expiredEvents.push(ev));
  const unsubChanged = onAuthChanged((val) => changedValues.push(val));

  try {
    localStorage.removeItem('tunecloud-token');
    dispatchStorageEvent({ key: 'tunecloud-token', oldValue: 'session-token-1', newValue: null });

    assert.equal(expiredEvents.length, 1);
    assert.equal(expiredEvents[0].type, AUTH_EXPIRED_EVENT);
    assert.equal(expiredEvents[0].detail?.reason, 'storage_logout');
    assert.equal(expiredEvents[0].detail?.status, 401);
    assert.equal(getAuthToken(), null);
    assert.deepEqual(changedValues, [null]);

    // Subsequent duplicate null storage event without an oldValue must not re-fire.
    dispatchStorageEvent({ key: 'tunecloud-token', newValue: null });
    assert.equal(expiredEvents.length, 1);
    assert.deepEqual(changedValues, [null]);
  } finally {
    unsubExpired();
    unsubChanged();
    setAuthToken(null);
  }
});

test('BUG-02: storage logout emits authExpired even when localStorage was not pre-cleared in synthetic event', () => {
  createTestDOM();
  setAuthToken('session-token-2');

  let expiredCalls = 0;
  const unsubExpired = onAuthExpired(() => {
    expiredCalls += 1;
    // Simulate App.jsx listener calling setAuthToken(null)
    setAuthToken(null);
  });
  let changedCalls = 0;
  const unsubChanged = onAuthChanged(() => {
    changedCalls += 1;
  });

  try {
    dispatchStorageEvent({ key: 'tunecloud-token', newValue: null });
    assert.equal(expiredCalls, 1);
    assert.equal(changedCalls, 1);
    assert.equal(getAuthToken(), null);
  } finally {
    unsubExpired();
    unsubChanged();
    setAuthToken(null);
  }
});

test('BUG-02: storage token rotation updates token and emits authChanged without authExpired', () => {
  createTestDOM();
  setAuthToken('old-token');

  let expiredCalls = 0;
  const changedValues = [];
  const unsubExpired = onAuthExpired(() => { expiredCalls += 1; });
  const unsubChanged = onAuthChanged((val) => changedValues.push(val));

  try {
    localStorage.setItem('tunecloud-token', 'new-token');
    dispatchStorageEvent({ key: 'tunecloud-token', oldValue: 'old-token', newValue: 'new-token' });

    assert.equal(expiredCalls, 0);
    assert.deepEqual(changedValues, ['new-token']);
    assert.equal(getAuthToken(), 'new-token');
  } finally {
    unsubExpired();
    unsubChanged();
    setAuthToken(null);
  }
});
