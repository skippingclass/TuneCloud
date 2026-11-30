import test, { beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchSpicyLyrics,
  convertSpicyLyricsBody,
  pickSearchResult,
  resetSpicyLyricsState,
  SPICY_LYRICS_CACHE_TTL_MS,
  isSpicyLyricsCacheExpired,
} from '../src/spicy-lyrics.js';

const target = { title: 'Bad Romance', artist: 'Lady Gaga', album: 'The Fame Monster', duration: 294.5 };
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });

const origApiKey = process.env.SPICY_LYRICS_API_KEY;
const origSecretKey = process.env.SPICY_LYRICS_SECRET_KEY;

beforeEach(() => {
  resetSpicyLyricsState();
  process.env.SPICY_LYRICS_API_KEY = 'sl_sk_test_key_1234567890';
  delete process.env.SPICY_LYRICS_SECRET_KEY;
});

after(() => {
  resetSpicyLyricsState();
  if (origApiKey === undefined) delete process.env.SPICY_LYRICS_API_KEY;
  else process.env.SPICY_LYRICS_API_KEY = origApiKey;
  if (origSecretKey === undefined) delete process.env.SPICY_LYRICS_SECRET_KEY;
  else process.env.SPICY_LYRICS_SECRET_KEY = origSecretKey;
});

test('spicy-lyrics sends no requests when API key is unset or malformed', async () => {
  let requests = 0;
  const options = { fetchImpl: async () => { requests++; throw new Error('Must not call network'); } };
  delete process.env.SPICY_LYRICS_API_KEY;
  assert.equal(await fetchSpicyLyrics(target, options), null);

  for (const key of ['', '   ', 'short', 'sl_sk_has space\nheader']) {
    process.env.SPICY_LYRICS_API_KEY = key;
    assert.equal(await fetchSpicyLyrics(target, options), null);
  }
  assert.equal(requests, 0);
});

test('spicy-lyrics searches, parses Syllable lyrics with partOfWord, background, opposite and community attribution', async () => {
  const requests = [];
  const result = await fetchSpicyLyrics(target, {
    fetchImpl: async (url, init) => {
      requests.push({ url, auth: init.headers.Authorization });
      if (url.includes('/v1/tracks/search')) {
        return json({
          Status: 200,
          Body: {
            results: [
              {
                id: '0SiywuOBRcynK0uKGWdCnn',
                title: 'Bad Romance',
                artists: ['Lady Gaga'],
                album: 'The Fame Monster',
                duration: 294.573,
                tier: 'exact',
                variants: [],
              },
            ],
          },
        });
      }
      return json({
        Status: 200,
        Body: {
          Type: 'Syllable',
          source: 'spicy_lyrics',
          SongWriters: ['Stefani Germanotta', 'Nadir Khayat'],
          UploadAttribution: {
            Uploader: {
              id: '790942393255329803',
              username: 'spikerko',
              url: 'https://spicylyrics.org/uid/790942393255329803',
            },
            Maker: {
              id: '816650334255579137',
              username: 'gc',
              url: 'https://spicylyrics.org/uid/816650334255579137',
            },
          },
          Content: [
            {
              Type: 'Vocal',
              OppositeAligned: false,
              Lead: {
                StartTime: 5.302,
                EndTime: 8.078,
                Syllables: [
                  { Text: 'Bad', StartTime: 5.302, EndTime: 6.582, IsPartOfWord: false },
                  { Text: 'ro', StartTime: 6.582, EndTime: 7.075, IsPartOfWord: true },
                  { Text: 'mance', StartTime: 7.075, EndTime: 8.078, IsPartOfWord: false },
                ],
              },
              Background: [
                {
                  StartTime: 7.2,
                  EndTime: 8.0,
                  Syllables: [
                    { Text: '(Ooh)', StartTime: 7.2, EndTime: 8.0, IsPartOfWord: false },
                  ],
                },
              ],
            },
            {
              Type: 'Vocal',
              OppositeAligned: true,
              Lead: {
                StartTime: 9.0,
                EndTime: 10.5,
                Syllables: [
                  { Text: 'Rah', StartTime: 9.0, EndTime: 10.5, IsPartOfWord: false },
                ],
              },
            },
          ],
        },
      });
    },
  });

  assert.equal(requests.length, 2);
  assert.equal(requests[0].auth, 'Bearer sl_sk_test_key_1234567890');
  assert.ok(requests[0].url.includes('/v1/tracks/search?'));
  assert.ok(requests[1].url.endsWith('/v1/lyrics/0SiywuOBRcynK0uKGWdCnn'));

  assert.equal(result.synced, true);
  assert.equal(result.type, 'syllable');
  assert.equal(result.source, 'spicy_lyrics');
  assert.equal(result.lyrics, '[00:05.30]Bad romance\n[00:09.00]Rah');
  assert.equal(result.lyrics.includes('<00:'), false);
  assert.ok(result.enhancedLyrics.includes('<00:06.58>ro<00:07.08>mance'));
  assert.deepEqual(result.attribution, {
    provider: 'spicy_lyrics',
    songWriters: ['Stefani Germanotta', 'Nadir Khayat'],
    uploader: { id: '790942393255329803', username: 'spikerko', url: 'https://spicylyrics.org/uid/790942393255329803' },
    maker: { id: '816650334255579137', username: 'gc', url: 'https://spicylyrics.org/uid/816650334255579137' },
  });
  assert.equal(result.richLines.length, 2);
  assert.equal(result.richLines[0].text, 'Bad romance');
  assert.equal(result.richLines[0].syllables[1].partOfWord, true);
  assert.equal(result.richLines[0].background[0].text, '(Ooh)');
  assert.equal(result.richLines[1].opposite, true);
});

test('spicy-lyrics enforces conditional attribution: omits uploader/maker for apple_music and spotify, strips unsafe URLs', () => {
  const apple = convertSpicyLyricsBody({
    Type: 'Line',
    source: 'apple_music',
    UploadAttribution: {
      Uploader: { id: '1', username: 'should_be_ignored', url: 'https://spicylyrics.org/uid/1' },
    },
    Content: [
      { Type: 'Vocal', OppositeAligned: false, Text: 'Line one', StartTime: 1.5, EndTime: 4.0 },
    ],
  });
  assert.equal(apple.synced, true);
  assert.equal(apple.type, 'line');
  assert.deepEqual(apple.attribution, { provider: 'apple_music' });
  assert.equal(apple.attribution.uploader, undefined);
  assert.equal(apple.attribution.maker, undefined);

  const communityNoMaker = convertSpicyLyricsBody({
    Type: 'Static',
    source: 'spicy_lyrics',
    UploadAttribution: {
      Uploader: { id: '2', username: 'Toriel', url: 'javascript:alert(1)' },
    },
    Lines: [{ Text: 'Static line one' }, { Text: 'Static line two' }],
  });
  assert.equal(communityNoMaker.synced, false);
  assert.equal(communityNoMaker.type, 'plain');
  assert.equal(communityNoMaker.lyrics, 'Static line one\nStatic line two');
  assert.deepEqual(communityNoMaker.attribution, {
    provider: 'spicy_lyrics',
    uploader: { id: '2', username: 'Toriel' },
  });
  assert.equal(communityNoMaker.attribution.maker, undefined);
});

test('spicy-lyrics search rejects version/other_artist/related tiers and retries one variant on 404', async () => {
  assert.equal(
    pickSearchResult(
      [
        { id: '1111111111111111111111', title: 'Bad Romance (Live)', artists: ['Lady Gaga'], duration: 294, tier: 'version' },
        { id: '2222222222222222222222', title: 'Bad Romance', artists: ['Cover Band'], duration: 294, tier: 'other_artist' },
        { id: '3333333333333333333333', title: 'Romance', artists: ['Lady Gaga'], duration: 294, tier: 'related' },
      ],
      target
    ),
    null
  );

  const calls = [];
  const res = await fetchSpicyLyrics(target, {
    fetchImpl: async url => {
      calls.push(url);
      if (url.includes('/v1/tracks/search')) {
        return json({
          Status: 200,
          Body: {
            results: [{
              id: 'PrimaryId1234567890123',
              title: 'Bad Romance',
              artists: ['Lady Gaga'],
              duration: 294.5,
              tier: 'exact',
              variants: [{ id: 'VariantId1234567890123', album: 'Deluxe', duration: 294.6 }],
            }],
          },
        });
      }
      if (url.endsWith('/PrimaryId1234567890123')) return json({ Status: 404, Body: { error: 'lyrics_not_found' } }, 404);
      return json({
        Status: 200,
        Body: {
          Type: 'Line',
          source: 'spotify',
          Content: [{ Type: 'Vocal', Text: 'Variant line', StartTime: 1.0, EndTime: 3.0 }],
        },
      });
    },
  });

  assert.equal(calls.length, 3);
  assert.equal(res.attribution.provider, 'spotify');
  assert.equal(res.lyrics, '[00:01.00]Variant line');
});

test('spicy-lyrics respects 429 Retry-After backoff without hammering upstream', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return json({ Status: 429, Body: { error: 'rate_limited' } }, 429, { 'retry-after': '30' });
  };
  assert.equal(await fetchSpicyLyrics(target, { fetchImpl }), null);
  assert.equal(await fetchSpicyLyrics(target, { fetchImpl }), null);
  assert.equal(calls, 1);
});

test('spicy-lyrics enforces 30-day cache TTL', () => {
  const now = Date.UTC(2026, 10, 30, 12, 0, 0);
  assert.equal(SPICY_LYRICS_CACHE_TTL_MS, 30 * 24 * 60 * 60 * 1000);
  assert.equal(isSpicyLyricsCacheExpired(new Date(now - 29 * 24 * 60 * 60 * 1000), now), false);
  assert.equal(isSpicyLyricsCacheExpired(new Date(now - 30 * 24 * 60 * 60 * 1000), now), true);
  assert.equal(isSpicyLyricsCacheExpired(null, now), true);
  assert.equal(isSpicyLyricsCacheExpired('invalid', now), true);
});
