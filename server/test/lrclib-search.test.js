import test from 'node:test';
import assert from 'node:assert/strict';
import {
  matchTitles,
  matchLrclibTitle,
  maxDurationDiffMs,
  isLrclibDurationCompatible,
  prepareTrackMeta,
} from '../src/lyrics/trackmatch.js';
import {
  MAX_LRCLIB_ATTEMPTS,
  buildLrclibVariants,
  buildLrclibAttempts,
  evaluateLrclibCandidate,
} from '../src/lyrics/lrclib-search.js';
import {
  fetchLrclibLyrics,
  searchLrclibCandidates,
  fetchLrclibCandidate,
} from '../src/lyrics.js';

function jsonResponse(payload, status = 200, headers = {}) {
  const body = payload === null || payload === undefined ? '' : JSON.stringify(payload);
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

test('BUG-06 (1): bleood — ancient regression fixture finds decorated synced lyrics', async () => {
  const calls = [];
  const mockFetch = async (url) => {
    const s = String(url);
    calls.push(s);
    if (s.includes('/api/get?')) {
      return jsonResponse({ message: 'Not found' }, 404);
    }
    if (s.includes('/api/search?')) {
      return jsonResponse([
        {
          id: 42935274,
          trackName: 'ancient @chx @yrsci',
          artistName: 'bleood',
          duration: 137,
          syncedLyrics: '[00:01.00] First ancient line\n[00:05.50] Second ancient line',
          plainLyrics: 'First ancient line\nSecond ancient line',
        },
      ]);
    }
    return jsonResponse(null, 404);
  };

  const result = await fetchLrclibLyrics(
    { title: 'ancient', artist: 'bleood', duration: 137 },
    { fetchImpl: mockFetch, timeoutMs: 3000 }
  );

  assert.ok(result, 'Expected LRCLIB to return a match for bleood — ancient');
  assert.equal(result.synced, true);
  assert.equal(result.source, 'lrclib');
  assert.ok(result.lyrics.includes('First ancient line'));
  assert.equal(calls.length, 2, 'Should exit early after /api/get 404 + /api/search hit');
});

test('BUG-06 (2): /api/get mismatched version (Live) is rejected in favor of valid /api/search match', async () => {
  const mockFetch = async (url) => {
    const s = String(url);
    if (s.includes('/api/get?')) {
      return jsonResponse({
        id: 1001,
        trackName: 'ancient (Live)',
        artistName: 'bleood',
        duration: 137,
        syncedLyrics: '[00:01.00] Live recording line',
        plainLyrics: 'Live recording line',
      });
    }
    if (s.includes('/api/search?')) {
      return jsonResponse([
        {
          id: 1002,
          trackName: 'ancient',
          artistName: 'bleood',
          duration: 137,
          syncedLyrics: '[00:01.00] Studio line',
          plainLyrics: 'Studio line',
        },
      ]);
    }
    return jsonResponse(null, 404);
  };

  const result = await fetchLrclibLyrics(
    { title: 'ancient', artist: 'bleood', duration: 137 },
    { fetchImpl: mockFetch, timeoutMs: 3000 }
  );

  assert.ok(result);
  assert.equal(result.synced, true);
  assert.equal(result.lyrics, '[00:01.00]Studio line');
});

test('BUG-06 (3): plain result from /api/get never suppresses synced match from /api/search', async () => {
  const mockFetch = async (url) => {
    const s = String(url);
    if (s.includes('/api/get?')) {
      return jsonResponse({
        id: 2001,
        trackName: 'ancient',
        artistName: 'bleood',
        duration: 137,
        syncedLyrics: null,
        plainLyrics: 'Plain only from get',
      });
    }
    if (s.includes('/api/search?')) {
      return jsonResponse([
        {
          id: 2002,
          trackName: 'ancient',
          artistName: 'bleood',
          duration: 138,
          syncedLyrics: '[00:02.00] Synced from search',
          plainLyrics: 'Synced from search',
        },
      ]);
    }
    return jsonResponse(null, 404);
  };

  const result = await fetchLrclibLyrics(
    { title: 'ancient', artist: 'bleood', duration: 137 },
    { fetchImpl: mockFetch, timeoutMs: 3000 }
  );

  assert.ok(result);
  assert.equal(result.synced, true);
  assert.equal(result.lyrics, '[00:02.00]Synced from search');

  // Plain fallback is still returned when no synced match exists anywhere.
  const plainOnly = await fetchLrclibLyrics(
    { title: 'ancient', artist: 'bleood', duration: 137 },
    {
      fetchImpl: async (url) => {
        if (String(url).includes('/api/get?')) {
          return jsonResponse({
            id: 2003,
            trackName: 'ancient',
            artistName: 'bleood',
            duration: 137,
            plainLyrics: 'Fallback plain text',
          });
        }
        return jsonResponse([]);
      },
      timeoutMs: 3000,
    }
  );
  assert.ok(plainOnly);
  assert.equal(plainOnly.synced, false);
  assert.equal(plainOnly.lyrics, 'Fallback plain text');
});

test('BUG-06 (4): decorated titles require matching artist and duration within 5s', async () => {
  const mkFetch = (candidate) => async (url) => {
    if (String(url).includes('/api/get?')) return jsonResponse(null, 404);
    return jsonResponse([candidate]);
  };

  // Wrong artist -> rejected
  const wrongArtist = await fetchLrclibLyrics(
    { title: 'ancient', artist: 'bleood', duration: 137 },
    {
      fetchImpl: mkFetch({
        id: 3001,
        trackName: 'ancient @foo',
        artistName: 'someone else',
        duration: 137,
        syncedLyrics: '[00:01.00] Wrong artist',
      }),
      timeoutMs: 2500,
    }
  );
  assert.equal(wrongArtist, null);

  // Duration differs by 20s -> rejected
  const wrongDuration = await fetchLrclibLyrics(
    { title: 'ancient', artist: 'bleood', duration: 137 },
    {
      fetchImpl: mkFetch({
        id: 3002,
        trackName: 'ancient @foo',
        artistName: 'bleood',
        duration: 157,
        syncedLyrics: '[00:01.00] Wrong duration',
      }),
      timeoutMs: 2500,
    }
  );
  assert.equal(wrongDuration, null);

  // Unknown target duration with decorated title -> rejected
  const unknownDur = await fetchLrclibLyrics(
    { title: 'ancient', artist: 'bleood', duration: 0 },
    {
      fetchImpl: mkFetch({
        id: 3003,
        trackName: 'ancient @foo',
        artistName: 'bleood',
        duration: 137,
        syncedLyrics: '[00:01.00] Unknown duration',
      }),
      timeoutMs: 2500,
    }
  );
  assert.equal(unknownDur, null);

  // Diff 3s and matching artist -> accepted
  const okDecorated = await fetchLrclibLyrics(
    { title: 'ancient', artist: 'bleood', duration: 137 },
    {
      fetchImpl: mkFetch({
        id: 3004,
        trackName: 'ancient @foo',
        artistName: 'bleood',
        duration: 140,
        syncedLyrics: '[00:01.00] Valid decorated line',
      }),
      timeoutMs: 2500,
    }
  );
  assert.ok(okDecorated);
  assert.equal(okDecorated.synced, true);
  assert.equal(okDecorated.lyrics, '[00:01.00]Valid decorated line');
});

test('BUG-06 (5): request limiting stops on 429/5xx, caps attempts at 12, respects deadline and 1 MiB limit', async () => {
  // 429 stops immediately after first request
  let rateLimitCalls = 0;
  const rateLimited = await fetchLrclibLyrics(
    { title: 'ancient', artist: 'bleood', duration: 137 },
    {
      fetchImpl: async () => {
        rateLimitCalls += 1;
        return new Response('Too Many Requests', { status: 429 });
      },
      timeoutMs: 3000,
    }
  );
  assert.equal(rateLimited, null);
  assert.equal(rateLimitCalls, 1, 'Must stop immediately after HTTP 429');

  // 503 after plain match returns already found plain fallback without more calls
  let outageCalls = 0;
  const partialResult = await fetchLrclibLyrics(
    { title: 'ancient', artist: 'bleood', duration: 137 },
    {
      fetchImpl: async (url) => {
        outageCalls += 1;
        if (String(url).includes('/api/get?')) {
          return jsonResponse({
            id: 4001,
            trackName: 'ancient',
            artistName: 'bleood',
            duration: 137,
            plainLyrics: 'Saved before outage',
          });
        }
        return new Response('Service Unavailable', { status: 503 });
      },
      timeoutMs: 3000,
    }
  );
  assert.ok(partialResult);
  assert.equal(partialResult.synced, false);
  assert.equal(partialResult.lyrics, 'Saved before outage');
  assert.equal(outageCalls, 2);

  // Attempt plan never exceeds 12 even with many variants
  const manyVariants = Array.from({ length: 10 }, (_, i) => ({
    title: `Track ${i}`,
    artist: `Artist ${i}, Guest ${i}`,
    primaryArtist: `Artist ${i}`,
    expectedTitle: 'Track 0',
    expectedArtist: 'Artist 0',
    durationMs: 180000,
  }));
  const attempts = buildLrclibAttempts(manyVariants);
  assert.equal(attempts.length, MAX_LRCLIB_ATTEMPTS);
  assert.equal(attempts.length, 12);

  // Deadline exhaustion prevents starting new attempts
  let slowCalls = 0;
  const timedOut = await fetchLrclibLyrics(
    { title: 'ancient', artist: 'bleood', duration: 137 },
    {
      fetchImpl: async () => {
        slowCalls += 1;
        await new Promise((r) => setTimeout(r, 350));
        return jsonResponse(null, 404);
      },
      timeoutMs: 1000,
    }
  );
  assert.equal(timedOut, null);
  assert.equal(slowCalls, 1, 'Must not start a second request once remaining budget drops below 700ms');

  // Oversized response (> 1 MiB) is cancelled and treated as unavailable
  let oversizedCalls = 0;
  const bigBody = JSON.stringify({ id: 9, trackName: 'ancient', artistName: 'bleood', plainLyrics: 'x'.repeat(1024 * 1024 + 100) });
  const oversized = await fetchLrclibLyrics(
    { title: 'ancient', artist: 'bleood', duration: 137 },
    {
      fetchImpl: async () => {
        oversizedCalls += 1;
        return new Response(bigBody, { status: 200, headers: { 'content-type': 'application/json' } });
      },
      timeoutMs: 3000,
    }
  );
  assert.equal(oversized, null);
  assert.equal(oversizedCalls, 1);
});

test('BUG-06 (6): matchLrclibTitle rules, duration helpers, evaluation, and unchanged matchTitles', () => {
  // Mandatory examples from Appendix A §4.1
  assert.deepEqual(matchLrclibTitle('ancient @chx @yrsci', 'ancient'), { matched: true, kind: 'decorated' });
  assert.deepEqual(matchLrclibTitle('ancient', 'ancient @chx'), { matched: true, kind: 'decorated' });
  assert.deepEqual(matchLrclibTitle('ancient (Live) @x', 'ancient'), { matched: false, kind: 'none' });
  assert.deepEqual(matchLrclibTitle('ancient remix @x', 'ancient'), { matched: false, kind: 'none' });
  assert.deepEqual(matchLrclibTitle('ancient feat. X', 'ancient'), { matched: true, kind: 'exact' });
  assert.deepEqual(matchLrclibTitle('ancient @chx', 'ancient @chx'), { matched: true, kind: 'exact' });

  // Additional version & handle edge cases
  assert.deepEqual(matchLrclibTitle('ancient @user.name', 'ancient'), { matched: true, kind: 'decorated' });
  assert.deepEqual(matchLrclibTitle('ancient slowed @x', 'ancient'), { matched: false, kind: 'none' });
  assert.deepEqual(matchLrclibTitle('ancient sped up @x', 'ancient'), { matched: false, kind: 'none' });
  assert.deepEqual(matchLrclibTitle('ancient acoustic @x', 'ancient'), { matched: false, kind: 'none' });
  assert.deepEqual(matchLrclibTitle('', 'ancient'), { matched: false, kind: 'none' });

  // Strict matchTitles for other providers must remain unchanged
  assert.equal(matchTitles('ancient @chx @yrsci', 'ancient'), false);
  assert.equal(matchTitles('ancient', 'ancient'), true);

  // Duration helpers (§4.2)
  assert.equal(maxDurationDiffMs(137000), 10000);
  assert.equal(maxDurationDiffMs(300000), 15000);
  assert.equal(maxDurationDiffMs(0), 0);
  assert.equal(isLrclibDurationCompatible(137000, 145000), true);
  assert.equal(isLrclibDurationCompatible(137000, 150000), false);
  assert.equal(isLrclibDurationCompatible(0, 137000), false);
  assert.equal(isLrclibDurationCompatible(137000, 0), false);

  // Variants preserve expectedTitle/expectedArtist even for title-only variant
  const variants = buildLrclibVariants({ title: 'bleood - ancient', artist: 'bleood', duration: 137 });
  assert.ok(variants.length >= 2);
  const titleOnly = variants.find((v) => v.artist === '');
  assert.ok(titleOnly, 'Expected a title-only variant');
  assert.equal(titleOnly.expectedTitle, 'ancient');
  assert.equal(titleOnly.expectedArtist, 'bleood');
  assert.equal(titleOnly.primaryArtist, 'bleood');

  // Empty expectedTitle never passes evaluation
  const emptyTargetEval = evaluateLrclibCandidate(prepareTrackMeta({ title: '', artist: 'bleood' }), {
    id: 1,
    trackName: 'ancient',
    artistName: 'bleood',
    duration: 137,
    syncedLyrics: '[00:01.00] Line',
  });
  assert.equal(emptyTargetEval.valid, false);
});

test('BUG-06 (7): searchLrclibCandidates aggregates search requests, deduplicates, keeps live/remix, caps at 30', async () => {
  const urls = [];
  const mockFetch = async (url) => {
    const s = String(url);
    urls.push(s);
    assert.ok(!s.includes('/api/get'), 'Manual search must only use /api/search');
    if (s.includes('track_name=ancient') && s.includes('artist_name=bleood')) {
      return jsonResponse([
        {
          id: 5001,
          trackName: 'ancient (Live)',
          artistName: 'bleood',
          duration: 145,
          syncedLyrics: '[00:01.00] Live',
        },
        {
          id: 5002,
          trackName: 'ancient (Remix)',
          artistName: 'bleood',
          duration: 160,
          plainLyrics: 'Remix plain',
        },
        {
          id: 'not-a-number',
          trackName: 'ancient',
          artistName: 'bleood',
          plainLyrics: 'Bad id',
        },
        {
          id: 5003,
          trackName: 'ancient',
          artistName: 'bleood',
          duration: 137,
        },
      ]);
    }
    // Second search returns a duplicate (5001), a valid match (5004), and 35 extras to verify 30-item cap
    const extras = Array.from({ length: 35 }, (_, i) => ({
      id: 6000 + i,
      trackName: `Other Track ${i}`,
      artistName: 'Other Artist',
      duration: 180,
      plainLyrics: `Lyrics ${i}`,
    }));
    return jsonResponse([
      {
        id: 5001,
        trackName: 'ancient (Live)',
        artistName: 'bleood',
        duration: 145,
        syncedLyrics: '[00:01.00] Live duplicate',
      },
      {
        id: 5004,
        trackName: 'ancient @chx @yrsci',
        artistName: 'bleood',
        duration: 137,
        syncedLyrics: '[00:01.00] Best match',
      },
      ...extras,
    ]);
  };

  const candidates = await searchLrclibCandidates(
    { title: 'ancient', artist: 'bleood', duration: 137 },
    { fetchImpl: mockFetch, timeoutMs: 4000 }
  );

  assert.ok(urls.length >= 2 && urls.length <= 6);
  assert.equal(candidates.length, 30, 'Manual search must be capped at 30 candidates');
  assert.equal(new Set(candidates.map((c) => c.id)).size, 30, 'IDs must be deduplicated');
  // Valid match sorts first
  assert.equal(candidates[0].id, '5004');
  assert.deepEqual(candidates[0], {
    id: '5004',
    providerId: 'lrclib',
    sourceName: 'LRCLIB',
    title: 'ancient @chx @yrsci',
    artist: 'bleood',
    durationSec: 137,
    syncType: 'line',
  });
  // Live and remix are NOT discarded in manual search
  assert.ok(candidates.some((c) => c.id === '5001' && c.title === 'ancient (Live)'));
  assert.ok(candidates.some((c) => c.id === '5002' && c.title === 'ancient (Remix)' && c.syncType === 'plain'));

  // Manual candidate fetch works without identity filtering
  const manualPick = await fetchLrclibCandidate(
    '5001',
    { title: 'completely different', artist: 'other' },
    {
      fetchImpl: async () => jsonResponse({
        id: 5001,
        trackName: 'ancient (Live)',
        artistName: 'bleood',
        duration: 145,
        syncedLyrics: '[00:01.00] Live picked manually',
      }),
    }
  );
  assert.ok(manualPick);
  assert.equal(manualPick.synced, true);
  assert.equal(manualPick.lyrics, '[00:01.00]Live picked manually');
  assert.equal(await fetchLrclibCandidate('bad-id', {}, { fetchImpl: mockFetch }), null);
});
