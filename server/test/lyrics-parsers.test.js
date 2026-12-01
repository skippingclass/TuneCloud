import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'zlib';
import { isCreditOrNotice } from '../src/lyrics/filter.js';
import { matchArtists, matchCandidate, matchTitles } from '../src/lyrics/trackmatch.js';
import { parseTtml, parseTtmlTimestamp } from '../src/lyrics/ttml.js';
import { parseYrc } from '../src/lyrics/yrc.js';
import { parseKrc } from '../src/lyrics/krc.js';
import { parseQrc } from '../src/lyrics/qrc.js';
import { filterSyncedLrc, parseImportedLyrics } from '../src/lyrics/lrc.js';
import { fetchNeteaseLyrics } from '../src/lyrics/providers/netease.js';
import { fetchAmllLyrics } from '../src/lyrics/providers/amll.js';
import { fetchUnisonLyrics } from '../src/lyrics/providers/unison.js';
import { fetchLrcRedLyrics } from '../src/lrc-red.js';
import { filterAndRankCandidates, resolveLyricsFromPipeline, searchAllCandidates } from '../src/lyrics/pipeline.js';

function encodeKrc(text) {
  const key = [
    0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47,
    0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69,
  ];
  const compressed = zlib.deflateSync(Buffer.from(text, 'utf8'));
  const encrypted = Buffer.allocUnsafe(compressed.length);
  for (let i = 0; i < compressed.length; i++) {
    encrypted[i] = compressed[i] ^ key[i % 16];
  }
  return Buffer.concat([Buffer.from('krc1', 'ascii'), encrypted]).toString('base64');
}

test('LyricFilter strips credits, section headers, and notices without touching real lyrics', () => {
  assert.equal(isCreditOrNotice('Written by: John Doe'), true);
  assert.equal(isCreditOrNotice('作词：林夕'), true);
  assert.equal(isCreditOrNotice('[Verse 1]'), true);
  assert.equal(isCreditOrNotice('[Куплет 2]'), true);
  assert.equal(isCreditOrNotice('纯音乐，请欣赏'), true);
  assert.equal(isCreditOrNotice('Instrumental'), true);
  assert.equal(isCreditOrNotice('I love this song'), false);
  assert.equal(isCreditOrNotice('Music makes me feel alive'), false);
});

test('TrackMatch enforces version compatibility and preserves AC/DC stage names', () => {
  assert.equal(matchTitles('Back in Black (Remastered 2011)', 'Back in Black'), true);
  assert.equal(matchTitles('Back in Black (Live)', 'Back in Black'), false);
  assert.equal(matchTitles('Song (Slowed + Reverb)', 'Song'), false);
  assert.equal(matchTitles('Song (Remix)', 'Song'), false);
  assert.equal(matchArtists('AC/DC', 'AC/DC'), true);
  assert.equal(matchArtists(['Daft Punk', 'Pharrell Williams'], 'Daft Punk'), true);
  assert.equal(matchCandidate(
    { title: 'One More Time', artist: 'Daft Punk', duration: 320 },
    'One More Time',
    ['Daft Punk'],
    321000
  ), true);
  assert.equal(matchCandidate(
    { title: 'One More Time', artist: 'Daft Punk', duration: 320 },
    'One More Time',
    ['Daft Punk'],
    350000
  ), false);
});

test('TTML parser extracts syllables, partOfWord, background vocals, duet opposite, and filters credits', () => {
  assert.equal(parseTtmlTimestamp('01:02.500'), 62500);
  assert.equal(parseTtmlTimestamp('12.34s'), 12340);
  assert.equal(parseTtmlTimestamp('500ms'), 500);

  const sample = `
  <tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" itunes:timing="word">
    <body><div>
      <p begin="0.500s" end="1.000s">Written by: Someone</p>
      <p begin="1.000s" end="4.000s" ttm:agent="v1">
        <span begin="1.000s" end="1.400s">Wa</span><span begin="1.400s" end="1.900s">nna</span>
        <span begin="2.000s" end="2.800s">dance</span>
        <span ttm:role="x-bg"><span begin="2.900s" end="3.800s">(yeah)</span></span>
        <span ttm:role="x-translation">Перевод</span>
      </p>
      <p begin="5.000s" end="7.000s" ttm:agent="v2">
        <span begin="5.000s" end="6.500s">Together</span>
      </p>
    </div></body>
  </tt>`;

  const res = parseTtml(sample, 180000);
  assert.ok(res);
  assert.equal(res.synced, true);
  assert.equal(res.type, 'syllable');
  assert.equal(res.richLines.length, 2);

  const first = res.richLines[0];
  assert.equal(first.text, 'Wanna dance');
  assert.equal(first.syllables.length, 3);
  assert.equal(first.syllables[0].text, 'Wa');
  assert.equal(first.syllables[0].partOfWord, true);
  assert.equal(first.syllables[1].text, 'nna');
  assert.equal(first.syllables[1].partOfWord, undefined);
  assert.equal(first.background?.length, 1);
  assert.equal(first.background[0].text, '(yeah)');
  assert.equal(first.background[0].syllables[0].startMs, 2900);

  const second = res.richLines[1];
  assert.equal(second.text, 'Together');
  assert.equal(second.opposite, true);
  assert.match(res.lyrics, /\[00:01\.00\]Wanna dance/);
});

test('YRC, KRC, and QRC parsers decode word-level timings, spacing, and backing vocals', () => {
  // NetEase YRC
  const yrc = '[1000,3000](1000,500,0)Hello(1500,500,0)world(2000,800,0)(ooh)\n';
  const yrcRes = parseYrc(yrc, 180000);
  assert.ok(yrcRes);
  assert.equal(yrcRes.type, 'syllable');
  assert.equal(yrcRes.richLines[0].text, 'Hello world');
  assert.equal(yrcRes.richLines[0].background[0].text, '(ooh)');

  // KuGou KRC (XOR + zlib + base64)
  const krcRaw = '[1000,4000]<0,1000,0>Hello <1000,2000,0>World\n[6000,3000]<0,1500,0>Second <1500,1000,0>Line\n';
  const krcRes = parseKrc(encodeKrc(krcRaw), 180000);
  assert.ok(krcRes);
  assert.equal(krcRes.type, 'syllable');
  assert.equal(krcRes.richLines.length, 2);
  assert.equal(krcRes.richLines[0].text, 'Hello World');
  assert.equal(krcRes.richLines[0].syllables[0].startMs, 1000);
  assert.equal(krcRes.richLines[0].syllables[0].endMs, 2000);

  // QQ Music QRC (plain text + offset + XML attribute wrapper)
  const qrcXml = '<?xml version="1.0"?><QrcInfos><Lyric_1 LyricContent="[offset:100]\n[2000,5000]Testing(2000,1000) QQ(3000,1500) Music(4500,2000)\n"/></QrcInfos>';
  const qrcRes = parseQrc(qrcXml, 180000);
  assert.ok(qrcRes);
  assert.equal(qrcRes.type, 'syllable');
  assert.equal(qrcRes.richLines[0].text, 'Testing QQ Music');
  assert.equal(qrcRes.richLines[0].startMs, 2100);
});

test('filterSyncedLrc strips credit lines and parseImportedLyrics supports TTML, LRC, and plain', () => {
  const cleaned = filterSyncedLrc('[00:00.00]作词：Someone\n[00:01.00][Verse 1]\n[00:02.00]Real line');
  assert.ok(cleaned);
  assert.equal(cleaned.lyrics, '[00:02.00]Real line');

  const importedTtml = parseImportedLyrics('<tt><body><div><p begin="1s" end="3s"><span begin="1s" end="2s">Hi</span></p></div></body></tt>');
  assert.equal(importedTtml.synced, true);
  assert.equal(importedTtml.type, 'syllable');
  assert.equal(importedTtml.source, 'imported');

  const importedPlain = parseImportedLyrics('Just plain\nlyrics');
  assert.equal(importedPlain.synced, false);
  assert.equal(importedPlain.type, 'plain');
});

test('lrc.red prefers TTML when files.ttml is advertised and falls back cleanly', async () => {
  const prevContact = process.env.LRC_RED_CONTACT_EMAIL;
  process.env.LRC_RED_CONTACT_EMAIL = 'test@example.net';
  try {
    const ttml = '<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1s" end="3s"><span begin="1s" end="2s">Apple</span> <span begin="2s" end="3s">Sync</span></p></div></body></tt>';
    const result = await fetchLrcRedLyrics(
      { title: 'Test Song', artist: 'Test Artist', duration: 120 },
      {
        fetchImpl: async (url) => {
          if (String(url).includes('/search.json')) {
            return new Response(JSON.stringify({
              hits: [{
                title: 'Test Song',
                artist: 'Test Artist',
                duration: 120,
                isrc: 'USAAA2600009',
                files: { ttml: '/s/USAAA2600009.ttml', lrc: '/s/USAAA2600009.lrc' },
              }],
            }));
          }
          if (String(url).endsWith('.ttml')) return new Response(ttml);
          return new Response('', { status: 404 });
        },
      }
    );
    assert.ok(result);
    assert.equal(result.source, 'lrc.red');
    assert.equal(result.type, 'syllable');
    assert.equal(result.richLines[0].text, 'Apple Sync');
  } finally {
    if (prevContact === undefined) delete process.env.LRC_RED_CONTACT_EMAIL;
    else process.env.LRC_RED_CONTACT_EMAIL = prevContact;
  }
});

test('NetEase, AMLL, Unison providers & parallel pipeline resolve word-synced lyrics and search candidates', async () => {
  const ttml = '<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1s" end="3s"><span begin="1s" end="2s">Hello</span> <span begin="2s" end="3s">AMLL</span></p></div></body></tt>';
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('music.163.com/api/cloudsearch/pc')) {
      return new Response(JSON.stringify({
        result: { songs: [{ id: 12345, name: 'Test Track', ar: [{ name: 'Test Artist' }], dt: 180000 }] },
      }));
    }
    if (u.includes('music.163.com/api/song/lyric')) {
      return new Response(JSON.stringify({
        yrc: { lyric: '[1000,2000](1000,1000,0)NetEase(2000,1000,0)Word\n' },
      }));
    }
    if (u.includes('api.amll.dev/v1/lyrics/search')) {
      return new Response(JSON.stringify({
        data: { items: [{ id: 77, title: 'Test Track', artists: ['Test Artist'], duration: 180 }] },
      }));
    }
    if (u.includes('api.amll.dev/v1/lyrics/get')) {
      return new Response(JSON.stringify({ data: { lyrics: ttml } }));
    }
    if (u.includes('unison.boidu.dev/lyrics?')) {
      return new Response(JSON.stringify({
        data: {
          song: 'Test Track',
          artist: 'Test Artist',
          duration: 180,
          format: 'ttml',
          lyrics: ttml,
          submitter: { displayName: 'CuratorOne', keyId: 'cur1' },
        },
      }));
    }
    return new Response('', { status: 404 });
  };

  const meta = { title: 'Test Track', artist: 'Test Artist', duration: 180 };
  const ne = await fetchNeteaseLyrics(meta, { fetchImpl: mockFetch });
  assert.equal(ne.source, 'netease');
  assert.equal(ne.type, 'syllable');

  const am = await fetchAmllLyrics(meta, { fetchImpl: mockFetch });
  assert.equal(am.source, 'amll');
  assert.equal(am.richLines[0].text, 'Hello AMLL');

  const uni = await fetchUnisonLyrics(meta, { fetchImpl: mockFetch });
  assert.equal(uni.source, 'unison');
  assert.equal(uni.attribution.uploader.username, 'CuratorOne');

  const piped = await resolveLyricsFromPipeline({
    enabledSources: ['amll', 'netease'],
    trackMeta: meta,
    fetchImpl: mockFetch,
  });
  assert.equal(piped.source, 'amll');

  const cands = await searchAllCandidates({
    enabledSources: ['amll', 'netease'],
    trackMeta: meta,
    fetchImpl: mockFetch,
  });
  assert.equal(cands.length, 2);
  assert.deepEqual(cands.map((c) => c.providerId), ['amll', 'netease']);

  // Regression: fuzzy OR-matches on artist tokens (e.g. Michael Jackson "Thriller" for "THRILL PILL - Аптека 3") are rejected
  const filtered = filterAndRankCandidates(
    [
      { id: '1', providerId: 'unison', sourceName: 'Unison', title: 'Thriller', artist: 'Michael Jackson', durationSec: 358, syncType: 'word' },
      { id: '2', providerId: 'unison', sourceName: 'Unison', title: 'Pill (feat. Emma Sameth)', artist: 'Heuse', durationSec: 135, syncType: 'word' },
      { id: '3', providerId: 'lrclib', sourceName: 'LRCLIB', title: 'Аптека 3', artist: 'THRILL PILL', durationSec: 188, syncType: 'line' },
      { id: '4', providerId: 'lrc.red', sourceName: 'lrc.red', title: 'Аптека 3', artist: 'THRILL PILL', durationSec: 188, syncType: 'word' },
    ],
    { title: 'Аптека 3', artist: 'THRILL PILL', duration: 188 },
    ['lrc.red', 'unison', 'lrclib']
  );
  assert.deepEqual(filtered.map((c) => c.id), ['4', '3']);
});
