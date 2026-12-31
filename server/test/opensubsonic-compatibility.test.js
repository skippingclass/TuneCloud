import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';
import NodeID3 from 'node-id3';
import { File, Picture, PictureType, ByteVector, TagTypes } from 'node-taglib-sharp';
import { parseFile } from 'music-metadata';
import sharp from 'sharp';
import { writeAudioTags } from '../src/tag-writer.js';

function audioFrames(data, format) {
  if (format === 'wav') {
    for (let offset = 12; offset + 8 <= data.length;) {
      const size = data.readUInt32LE(offset + 4);
      if (data.toString('ascii', offset, offset + 4) === 'data') return data.subarray(offset + 8, offset + 8 + size);
      offset += 8 + size + (size % 2);
    }
  } else if (format === 'wma') {
    const offset = data.indexOf(Buffer.from('3626b2758e66cf11a6d900aa0062ce6c', 'hex'));
    assert.ok(offset >= 0);
    return data.subarray(offset + 50, offset + Number(data.readBigUInt64LE(offset + 16)));
  } else {
    let start = 0;
    if (data.toString('ascii', 0, 3) === 'ID3') start = 10 + ((data[6] << 21) | (data[7] << 14) | (data[8] << 7) | data[9]);
    const end = data.toString('ascii', data.length - 128, data.length - 125) === 'TAG' ? data.length - 128 : data.length;
    return data.subarray(start, end);
  }
  throw new Error('Audio payload not found');
}

for (const format of ['wav', 'wma', 'aac']) test(`${format}: edits round-trip without changing encoded audio`, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tunecloud-format-'));
  try {
    const file = path.join(dir, `song.${format}`);
    await fs.copyFile(new URL(`./fixtures/tags/sample.${format}`, import.meta.url), file);
    const before = await parseFile(file);
    const frames = audioFrames(await fs.readFile(file), format);
    assert.ok(frames.length > 0);
    writeAudioTags(file, format, { title: 'Edited 曲名', artist: 'Artist', album: 'Album', genre: 'Rock', trackNumber: 7, year: 2026 });
    const after = await parseFile(file);
    assert.equal(after.common.title, 'Edited 曲名'); assert.equal(after.common.artist, 'Artist');
    assert.equal(after.common.album, 'Album'); assert.equal(after.common.track.no, 7); assert.equal(after.common.year, 2026);
    assert.equal(after.format.numberOfSamples, before.format.numberOfSamples);
    assert.equal(after.format.sampleRate, before.format.sampleRate);
    assert.deepEqual(audioFrames(await fs.readFile(file), format), frames);
    writeAudioTags(file, format, { artist: '', album: '', genre: '', trackNumber: null, year: null });
    const cleared = await parseFile(file);
    assert.ok(!cleared.common.artist); assert.ok(!cleared.common.album); assert.ok(!cleared.common.genre?.length);
    assert.deepEqual(audioFrames(await fs.readFile(file), format), frames);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

const databaseUrl = process.env.TEST_DATABASE_URL;
test('OpenSubsonic sync, artwork, edition identity and complete tag metadata', { skip: !databaseUrl }, async t => {
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const schema = 'compat_' + crypto.randomBytes(8).toString('hex');
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(databaseUrl); url.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = url.toString(); process.env.DOTENV_CONFIG_PATH = '/dev/null';
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex'); process.env.TAG_EDITING_ENABLED = 'true';
  process.env.ARTIST_IMAGE_LOOKUP = 'false';
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tunecloud-compat-'));
  process.env.MUSIC_DIR = dir; process.env.COVERS_DIR = path.join(dir, 'covers'); await fs.mkdir(process.env.COVERS_DIR);
  const { default: pool, initDb, query } = await import('../src/db.js');
  const { scanSingleFile, scanDirectory } = await import('../src/scanner.js');
  const cover = await import('../src/cover.js');
  const auth = await import('../src/auth.js');
  let app;
  try {
    await initDb(); app = await (await import('../src/index.js')).buildApp(); app.log.level = 'silent';
    const password = 'compat-password';
    const user = (await query("INSERT INTO users(username,password_hash,is_admin,subsonic_secret) VALUES('audit',$1,true,$2) RETURNING *", [await auth.hashPassword(password), auth.encryptSubsonicSecret(password)])).rows[0];
    const headers = { authorization: 'Bearer ' + auth.signToken(user) };
    const salt = 'compat'; const credentials = { u: 'audit', s: salt, t: crypto.createHash('md5').update(password + salt).digest('hex'), f: 'json', c: 'Symfonium', v: '1.16.1' };
    const request = (endpoint, params = {}) => app.inject('/rest/' + endpoint + '?' + new URLSearchParams({ ...credentials, ...params }));
    const sub = async (endpoint, params) => { const response = await request(endpoint, params); assert.equal(response.statusCode, 200, response.body); return response.json()['subsonic-response']; };
    const edit = (id, payload) => app.inject({ method: 'PUT', url: `/api/tags/${id}`, headers, payload });
    const front = await sharp({ create: { width: 240, height: 160, channels: 3, background: '#ff0000' } }).png().toBuffer();
    const back = await sharp({ create: { width: 240, height: 160, channels: 3, background: '#0000ff' } }).png().toBuffer();
    const make = async (name, tags, pictures = [front]) => {
      const file = path.join(dir, name + '.mp3'); await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.copyFile(new URL('./fixtures/tags/sample.mp3', import.meta.url), file);
      NodeID3.removeTags(file); NodeID3.write(tags, file);
      const audio = File.createFromPath(file);
      audio.tag.pictures = pictures.map((bytes, index) => Picture.fromFullData(ByteVector.fromByteArray(bytes), index === pictures.length - 1 ? PictureType.FrontCover : PictureType.BackCover, 'image/png', String(index)));
      audio.save(); audio.dispose(); assert.equal(await scanSingleFile(file), true);
      return (await query('SELECT * FROM tracks WHERE file_path=$1', [file])).rows[0];
    };
    await t.test('empty queries enumerate, counts of zero stay zero, requested pages exceed 100 and ties are stable', async () => {
      await query(`INSERT INTO tracks(file_path,file_name,title) SELECT '/virtual/'||n, n||'.mp3','Same' FROM generate_series(1,253) n`);
      const ids = (await query('SELECT id FROM tracks ORDER BY id')).rows.map(r => String(r.id));
      for (const query of [undefined, '', '""']) {
        const params = { songCount: '125', artistCount: '0', albumCount: '0', ...(query === undefined ? {} : { query }) };
        const first = (await sub('search3.view', params)).searchResult3;
        assert.deepEqual(first.song.map(s => s.id), ids.slice(0, 125)); assert.deepEqual(first.artist, []); assert.deepEqual(first.album, []);
        const second = (await sub('search3', { ...params, songOffset: '125' })).searchResult3;
        assert.deepEqual(second.song.map(s => s.id), ids.slice(125, 250));
        const last = (await sub('search3', { ...params, songOffset: '250' })).searchResult3;
        assert.deepEqual(last.song.map(s => s.id), ids.slice(250));
      }
      const form = await app.inject({ method: 'POST', url: '/rest/search3', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ ...credentials, songCount: '0', artistCount: '0', albumCount: '0' }).toString() });
      assert.deepEqual(form.json()['subsonic-response'].searchResult3, { artist: [], album: [], song: [] });
      assert.equal((await sub('search3', { songCount: '10001' })).status, 'failed');
      await query('DELETE FROM tracks');
    });
    await t.test('authenticated sync remains available beyond the web rate limit', async () => {
      for (let n = 0; n < 305; n++) assert.equal((await request('ping')).statusCode, 200);
      assert.equal((await app.inject('/rest/ping?u=audit&p=bad&f=json')).json()['subsonic-response'].status, 'failed');
    });
    let rich, richAlbum;
    await t.test('front cover wins; artist URLs are directly usable; requested cover size is honored', async () => {
      rich = await make('Rich/song', { title: 'Rich', artist: 'Simon & Garfunkel', album: 'Rich', performerInfo: 'Simon & Garfunkel' }, [back, front]);
      richAlbum = (await query('SELECT * FROM albums WHERE id=$1', [rich.album_id])).rows[0];
      assert.deepEqual(await fs.readFile(cover.coverUrl(richAlbum.cover_path)), front);
      const artist = (await sub('getArtist', { id: String(rich.artist_id) })).artist;
      assert.equal(artist.name, 'Simon & Garfunkel');
      assert.equal(artist.coverArt, `ar-${rich.artist_id}`);
      const image = await app.inject(new URL(artist.artistImageUrl).pathname);
      assert.equal(image.statusCode, 200); assert.deepEqual(image.rawPayload, front);
      const viaCoverArt = await request('getCoverArt', { id: artist.coverArt });
      assert.equal(viaCoverArt.statusCode, 200); assert.deepEqual(viaCoverArt.rawPayload, front);
      const info = (await sub('getArtistInfo2', { id: String(rich.artist_id) })).artistInfo2;
      assert.ok(info.smallImageUrl.startsWith('http'));
      process.env.PUBLIC_URL = 'https://music.example.test';
      assert.ok((await sub('getArtistInfo2', { id: String(rich.artist_id) })).artistInfo2.smallImageUrl.startsWith('https://music.example.test/api/cover/'));
      delete process.env.PUBLIC_URL;
      for (let n = 0; n < 305; n++) assert.equal((await app.inject(new URL(artist.artistImageUrl).pathname)).statusCode, 200);
      const small = await request('getCoverArt', { id: `al-${rich.album_id}`, size: '32' });
      const dimensions = await sharp(small.rawPayload).metadata(); assert.equal(dimensions.width, 128);
      const listed = (await sub('getArtists')).artists.index.flatMap(i => i.artist); assert.ok(listed.some(a => a.name === 'Simon & Garfunkel'));
    });
    await t.test('feature credits have distinct real artist IDs and rich tags survive import and editing', async () => {
      const file = rich.file_path; const tagged = File.createFromPath(file);
      tagged.tag.performers = ['Alice feat. Bob']; tagged.tag.genres = ['Rock', 'Pop']; tagged.tag.composers = ['Composer'];
      tagged.tag.disc = 2; tagged.tag.discCount = 4; tagged.tag.isCompilation = true;
      tagged.tag.musicBrainzArtistId = '6d7d6c55-bd3e-4382-8c21-0a665022f114'; tagged.save(); tagged.dispose();
      await scanSingleFile(file);
      const song = (await sub('getSong', { id: String(rich.id) })).song;
      assert.deepEqual(song.artists.map(a => a.name), ['Alice', 'Bob']); assert.notEqual(song.artists[0].id, song.artists[1].id);
      for (const artist of song.artists) assert.equal((await query('SELECT name FROM artists WHERE id=$1', [artist.id])).rows[0].name, artist.name);
      assert.equal((await sub('getArtist', { id: song.artists[0].id })).artist.musicBrainzId, '6d7d6c55-bd3e-4382-8c21-0a665022f114');
      const indexed = (await sub('getArtists')).artists.index.flatMap(i => i.artist);
      assert.ok(!indexed.some(a => a.name === 'Composer'), 'composer-only credits must not appear in getArtists');
      const searchedComposer = (await sub('search3', { query: 'Composer', artistCount: '10', albumCount: '0', songCount: '0' })).searchResult3.artist || [];
      assert.ok(!searchedComposer.some(a => a.name === 'Composer'), 'composer-only credits must not appear in search3 artists');
      const guest = indexed.find(a => a.id === song.artists[1].id);
      assert.ok(guest.albumCount > 0);
      assert.equal(guest.coverArt, `ar-${guest.id}`);
      // Feature-only artists without a real portrait must return 404 instead of borrowing another artist's album cover.
      assert.equal((await app.inject(new URL(guest.artistImageUrl).pathname)).statusCode, 404);
      assert.equal((await request('getCoverArt', { id: guest.coverArt })).statusCode, 404);
      // Once a real portrait is cached on disk, both artistImageUrl and getCoverArt(ar-<id>) serve it.
      await fs.writeFile(path.join(process.env.COVERS_DIR, `artist_${guest.id}.jpg`), back);
      const guestPortrait = await app.inject(new URL(guest.artistImageUrl).pathname);
      assert.equal(guestPortrait.statusCode, 200); assert.deepEqual(guestPortrait.rawPayload, back);
      const guestSubCover = await request('getCoverArt', { id: guest.coverArt });
      assert.equal(guestSubCover.statusCode, 200); assert.deepEqual(guestSubCover.rawPayload, back);
      await fs.unlink(path.join(process.env.COVERS_DIR, `artist_${guest.id}.jpg`));
      // Top songs for feature-only artists include credited appearances.
      const guestTop = (await sub('getTopSongs', { id: guest.id })).topSongs.song;
      assert.ok(guestTop.some(s => s.id === String(rich.id)));
      assert.deepEqual(song.genres, [{ name: 'Rock' }, { name: 'Pop' }]);
      assert.ok((await sub('getSongsByGenre', { genre: 'Rock' })).songsByGenre.song.some(s => s.id === String(rich.id)));
      const genres = (await sub('getGenres')).genres.genre.map(g => g.value); assert.ok(genres.includes('Rock')); assert.ok(genres.includes('Pop')); assert.ok(!genres.includes('Rock, Pop'));
      const row = (await query('SELECT composer FROM tracks WHERE id=$1', [rich.id])).rows[0]; assert.equal(row.composer, 'Composer');
      assert.equal(song.contributors[0].artist.name, 'Composer');
      assert.equal((await query('SELECT name FROM artists WHERE id=$1', [song.contributors[0].artist.id])).rows[0].name, 'Composer');
      const album = (await query('SELECT compilation,disc_count FROM albums WHERE id=$1', [rich.album_id])).rows[0]; assert.deepEqual(album, { compilation: true, disc_count: 4 });
      assert.equal((await edit(rich.id, { title: 'Edited', genres: ['Jazz', 'Soul'], discTotal: 5 })).statusCode, 200);
      assert.deepEqual((await parseFile(file)).common.genre, ['Jazz', 'Soul']);
      assert.equal((await query('SELECT disc_count FROM albums WHERE id=$1', [rich.album_id])).rows[0].disc_count, 5);
    });
    await t.test('moving tracks between albums refreshes their unique artwork immediately', async () => {
      const other = await make('Rich/other', { title: 'Other', artist: 'Simon & Garfunkel', album: 'Other', performerInfo: 'Simon & Garfunkel' }, [back]);
      const response = await edit(rich.id, { album: 'Other' }); assert.equal(response.statusCode, 200, response.body);
      const moved = (await query('SELECT album_id FROM tracks WHERE id=$1', [rich.id])).rows[0]; assert.equal(moved.album_id, other.album_id);
      const song = (await sub('getSong', { id: String(rich.id) })).song;
      assert.deepEqual((await request('getCoverArt', { id: song.coverArt })).rawPayload, front);
      await scanDirectory(dir); assert.deepEqual((await request('getCoverArt', { id: song.coverArt })).rawPayload, front);
    });
    await t.test('editions in different folders keep separate IDs and artwork after rescans', async () => {
      const original = await make('Original/song', { title: 'Original', artist: 'Same', album: 'Same Album', year: '2001' }, [front]);
      const remaster = await make('Remaster/song', { title: 'Remaster', artist: 'Same', album: 'Same Album', year: '2020' }, [back]);
      assert.notEqual(original.album_id, remaster.album_id);
      await scanDirectory(dir, { full: true });
      const rows = (await query('SELECT id,album_id FROM tracks WHERE id=ANY($1::int[]) ORDER BY id', [[original.id, remaster.id]])).rows;
      assert.deepEqual(rows.map(r => r.album_id), [original.album_id, remaster.album_id]);
    });
    await t.test('embedded lyrics reach OpenSubsonic; orphan artwork is removed; empty playlists omit broken cover IDs', async () => {
      NodeID3.update({ unsynchronisedLyrics: { language: 'eng', text: 'Embedded lyric' } }, rich.file_path);
      const lyrics = (await sub('getLyricsBySongId', { id: String(rich.id) })).lyricsList.structuredLyrics;
      assert.equal(lyrics[0].line[0].value, 'Embedded lyric');
      assert.equal((await edit(rich.id, { album: '' })).statusCode, 200);
      assert.ok((await query('SELECT cover_path FROM tracks WHERE id=$1', [rich.id])).rows[0].cover_path);
      const file = File.createFromPath(rich.file_path); file.tag.pictures = []; file.save(); file.dispose();
      await cover.extractAllMissingCovers({ force: true });
      assert.equal((await query('SELECT cover_path FROM tracks WHERE id=$1', [rich.id])).rows[0].cover_path, null);
      const playlist = (await sub('createPlaylist', { name: 'No cover', songId: String(rich.id) })).playlist;
      assert.equal(playlist.coverArt, undefined);
    });
    await t.test('WAV, WMA and AAC edits work through the staged HTTP writer', async () => {
      for (const format of ['wav', 'wma', 'aac']) {
        const file = path.join(dir, 'http.' + format);
        await fs.copyFile(new URL(`./fixtures/tags/sample.${format}`, import.meta.url), file);
        const before = audioFrames(await fs.readFile(file), format);
        const track = (await query('INSERT INTO tracks(file_path,file_name,format) VALUES($1,$2,$3) RETURNING id', [file, path.basename(file), format])).rows[0];
        const response = await edit(track.id, { title: 'HTTP edited', artist: 'HTTP Artist', album: 'HTTP Album' });
        assert.equal(response.statusCode, 200, response.body);
        assert.equal((await parseFile(file)).common.title, 'HTTP edited');
        assert.deepEqual(audioFrames(await fs.readFile(file), format), before);
      }
    });
    await t.test('artist release shelves filter the full collection before pagination and exclude the current album', async () => {
      const a = (await query("INSERT INTO artists(name) VALUES('Shelf Artist') RETURNING id")).rows[0].id;
      const b = (await query("INSERT INTO artists(name) VALUES('Other Shelf Artist') RETURNING id")).rows[0].id;
      const albums = (await query(`INSERT INTO albums(title,artist_id,year) SELECT 'Shelf '||n,$1,2020+n FROM generate_series(0,13) n RETURNING id`, [a])).rows;
      for (const [index, album] of albums.entries()) await query(`INSERT INTO tracks(file_path,file_name,album_id,missing_since) VALUES($1,'shelf.mp3',$2,$3)`, ['/virtual/shelf-'+album.id, album.id, index === 13 ? new Date() : null]);
      const unrelated = (await query("INSERT INTO albums(title,artist_id,year) VALUES('Unrelated',$1,2099) RETURNING id", [b])).rows[0].id;
      await query("INSERT INTO tracks(file_path,file_name,album_id) VALUES('/virtual/unrelated','other.mp3',$1)", [unrelated]);
      const get = offset => app.inject({ url: `/api/albums?artist_id=${a}&exclude_id=${albums[0].id}&sort=year_desc&limit=10&offset=${offset}`, headers });
      const first = (await get(0)).json(); const next = (await get(10)).json();
      assert.equal(first.total, 12); assert.equal(first.albums.length, 10); assert.equal(next.albums.length, 2);
      assert.equal(first.albums[0].year, 2032);
      const rows = [...first.albums, ...next.albums];
      assert.equal(new Set(rows.map(row => row.id)).size, 12);
      assert.ok(rows.every(row => row.artist_id === a && row.id !== albums[0].id));
      assert.equal((await app.inject({ url: '/api/albums?artist_id=bad', headers })).statusCode, 400);
    });
    await t.test('guest artist pages resolve legacy comma credits and distinguish primary releases from appearances', async () => {
      const main = (await query("INSERT INTO artists(name) VALUES('Scally Milano') RETURNING id")).rows[0].id;
      const album = (await query("INSERT INTO albums(title,artist_id) VALUES('Really Rich',$1) RETURNING id", [main])).rows[0].id;
      const rows = (await query(`INSERT INTO tracks(file_path,file_name,title,artist_id,album_id,track_artist_credit,album_artist_credit)
        VALUES('/legacy/feature','feature.flac','Два',$1,$2,'Scally Milano, 163ONMYNECK, FEARMUCH','Scally Milano'),
              ('/legacy/solo','solo.flac','Solo',$1,$2,'Scally Milano','Scally Milano') RETURNING id`, [main,album])).rows;
      const byName = await app.inject({ url: '/api/artists/by-name?name=163ONMYNECK', headers });
      assert.equal(byName.statusCode, 200, byName.body);
      const guest = byName.json(); assert.equal(guest.artist.name, '163ONMYNECK');
      assert.equal(guest.artist.id, null, 'GET /api/artists/by-name must remain read-only without inserting an artist row');
      assert.equal((await query("SELECT 1 FROM artists WHERE LOWER(name) = '163onmyneck'")).rows.length, 0);
      assert.deepEqual(guest.tracks.map(t => t.id), [rows[0].id]);
      assert.equal(guest.artist.track_count, 1); assert.equal(guest.albums[0].is_primary_album, false);
      assert.equal((await app.inject({ url: '/api/artists/by-name?name=163ON', headers })).statusCode, 404);
      // Ampersands remain part of a band name, never an inferred guest.
      assert.equal((await app.inject({ url: '/api/artists/by-name?name=Garfunkel', headers })).statusCode, 404);
      const tagged = await make('Features/song', { title: 'Tagged feature', album: 'Features', artist: 'Scally Milano, 163ONMYNECK, FEARMUCH', performerInfo: 'Scally Milano' });
      const refs = (await sub('getSong', { id: String(tagged.id) })).song.artists;
      assert.deepEqual(refs.map(a => a.name), ['Scally Milano','163ONMYNECK','FEARMUCH']);
      const byId = (await app.inject({ url: `/api/artists/${refs[1].id}`, headers })).json();
      assert.deepEqual(byId.tracks.map(t => t.id).sort((x, y) => x - y), [rows[0].id, tagged.id].sort((x, y) => x - y));
      const byNameAfterScan = (await app.inject({ url: '/api/artists/by-name?name=163ONMYNECK', headers })).json();
      assert.equal(String(byNameAfterScan.artist.id), refs[1].id);
    });
    await t.test('GIF content types, radio response names and editing capabilities are accurate', async () => {
      const gif = await sharp(front).gif().toBuffer(); await fs.writeFile(path.join(process.env.COVERS_DIR, 'test.gif'), gif);
      const response = await app.inject('/api/cover/test.gif'); assert.equal(response.headers['content-type'], 'image/gif');
      const caps = (await app.inject({ url: '/api/tags/capabilities', headers })).json(); assert.equal(caps.enabled, true);
      for (const format of ['flac', 'mp3', 'ogg', 'opus', 'm4a', 'aac', 'wma', 'wav']) assert.ok(caps.formats.includes(format));
      process.env.TAG_EDITING_ENABLED = 'false';
      assert.equal((await app.inject({ url: '/api/tags/capabilities', headers })).json().enabled, false);
      assert.equal((await edit(rich.id, { title: 'Forbidden' })).statusCode, 403); process.env.TAG_EDITING_ENABLED = 'true';
      const radio = (await sub('getInternetRadioStations')).internetRadioStations; assert.deepEqual(radio.internetRadioStation, []); assert.equal(radio.station, undefined);
    });
    await t.test('discTitles, cached Subsonic lyrics, and multi-genre/artist album discovery work end-to-end', async () => {
      const makeFlac = async (name, { title, artist, album, disc, discCount, discSubtitle, genre }) => {
        const file = path.join(dir, name + '.flac');
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.copyFile(new URL('./fixtures/tags/sample.flac', import.meta.url), file);
        const audio = File.createFromPath(file);
        audio.tag.title = title;
        audio.tag.performers = [artist];
        audio.tag.albumArtists = [artist];
        audio.tag.album = album;
        audio.tag.disc = disc;
        audio.tag.discCount = discCount;
        audio.tag.genres = [genre];
        audio.getTag(TagTypes.Xiph, true).setFieldAsStrings('DISCSUBTITLE', discSubtitle);
        audio.save();
        audio.dispose();
        assert.equal(await scanSingleFile(file), true);
        return (await query('SELECT * FROM tracks WHERE file_path=$1', [file])).rows[0];
      };
      const d1 = await makeFlac('MultiDisc/CD1/01', { title: 'Part One', artist: 'Che', album: 'REST IN BASS: ENCORE', disc: 1, discCount: 2, discSubtitle: 'REST IN BASS', genre: 'Rage' });
      const d2 = await makeFlac('MultiDisc/CD2/01', { title: 'Part Two', artist: 'Che', album: 'REST IN BASS: ENCORE', disc: 2, discCount: 2, discSubtitle: 'ENCORE', genre: 'Hip-Hop' });
      assert.equal(d1.album_id, d2.album_id);
      const albJson = (await sub('getAlbum', { id: String(d1.album_id) })).album;
      assert.deepEqual(albJson.discTitles, [
        { disc: 1, title: 'REST IN BASS' },
        { disc: 2, title: 'ENCORE' },
      ]);
      const albXml = await request('getAlbum', { id: String(d1.album_id), f: 'xml' });
      assert.equal(albXml.statusCode, 200);
      assert.ok(albXml.body.includes('<discTitles><discTitle disc="1" title="REST IN BASS"/><discTitle disc="2" title="ENCORE"/></discTitles>'));

      // BUG-07: OpenSubsonic ignores stale metadata_key cache, serves valid key, and honors user_lyrics_settings.
      const { loadTrackMetaForLyrics } = await import('../src/lyrics-cache.js');
      const { saveUserLyricsSources, DEFAULT_LYRICS_SOURCES } = await import('../src/lyrics-settings.js');

      // Track with no embedded lyrics so stale/disabled cache returns empty lyricsList, not embedded fallback.
      const cleanTrack = await make('LyricsCache/clean', { title: 'Cache Check Song', artist: 'Cache Artist', album: 'Cache Album' });
      await query(
        `INSERT INTO track_lyrics (track_id, synced, type, lyrics, source, metadata_key)
         VALUES ($1, true, 'synced', $2, 'lrclib', 'stale-metadata-key')
         ON CONFLICT (track_id) DO UPDATE SET synced = true, lyrics = EXCLUDED.lyrics, source = EXCLUDED.source, metadata_key = EXCLUDED.metadata_key`,
        [cleanTrack.id, '[00:01.00] STALE']
      );
      const staleById = (await sub('getLyricsBySongId', { id: String(cleanTrack.id) })).lyricsList.structuredLyrics;
      assert.equal(staleById.length, 0, 'Stale metadata_key cache must not be returned by getLyricsBySongId');
      const staleLegacy = (await sub('getLyrics', { artist: 'Cache Artist', title: 'Cache Check Song' })).lyrics;
      assert.equal(staleLegacy.value, '', 'Stale metadata_key cache must not be returned by getLyrics');

      // Even on a track with embedded plain lyrics (d1), stale synced cache must NOT override embedded lyrics.
      await query(
        `INSERT INTO track_lyrics (track_id, synced, type, lyrics, source, metadata_key)
         VALUES ($1, true, 'synced', $2, 'lrclib', 'stale-metadata-key')
         ON CONFLICT (track_id) DO UPDATE SET synced = true, lyrics = EXCLUDED.lyrics, source = EXCLUDED.source, metadata_key = EXCLUDED.metadata_key`,
        [d1.id, '[00:01.00] STALE']
      );
      const d1Stale = (await sub('getLyricsBySongId', { id: String(d1.id) })).lyricsList.structuredLyrics;
      assert.ok(d1Stale.every((entry) => entry.line.every((l) => !String(l.value).includes('STALE'))), 'Stale cache must not leak');

      // Update metadata_key to current track key -> cached synced lyrics reach OpenSubsonic.
      const cleanMeta = await loadTrackMetaForLyrics(cleanTrack.id);
      const d1Meta = await loadTrackMetaForLyrics(d1.id);
      assert.ok(cleanMeta?.lyrics_key && d1Meta?.lyrics_key);
      await query(
        `UPDATE track_lyrics SET lyrics = $2, metadata_key = $3 WHERE track_id = $1`,
        [cleanTrack.id, '[00:01.50] Fresh line', cleanMeta.lyrics_key]
      );
      await query(
        `UPDATE track_lyrics SET lyrics = $2, metadata_key = $3 WHERE track_id = $1`,
        [d1.id, '[00:01.50] First line\n[00:05.00] Second line', d1Meta.lyrics_key]
      );
      const cachedLyrics = (await sub('getLyricsBySongId', { id: String(d1.id) })).lyricsList.structuredLyrics;
      assert.equal(cachedLyrics.length, 1);
      assert.equal(cachedLyrics[0].synced, true);
      assert.equal(cachedLyrics[0].line[0].start, 1500);
      assert.equal(cachedLyrics[0].line[0].value, 'First line');
      const validLegacy = (await sub('getLyrics', { artist: 'Cache Artist', title: 'Cache Check Song' })).lyrics;
      assert.equal(validLegacy.value, 'Fresh line');

      // Disable lrclib in user_lyrics_settings -> cached lrclib lyrics must not be served.
      const disabledLrclib = DEFAULT_LYRICS_SOURCES.map((s) => (s.id === 'lrclib' ? { ...s, enabled: false } : { ...s }));
      await saveUserLyricsSources(user.id, disabledLrclib);
      const disabledById = (await sub('getLyricsBySongId', { id: String(cleanTrack.id) })).lyricsList.structuredLyrics;
      assert.equal(disabledById.length, 0, 'Disabled lyrics source must not be served via OpenSubsonic');
      const disabledLegacy = (await sub('getLyrics', { artist: 'Cache Artist', title: 'Cache Check Song' })).lyrics;
      assert.equal(disabledLegacy.value, '', 'Disabled lyrics source must not be served via getLyrics');
      await query('DELETE FROM user_lyrics_settings WHERE user_id = $1', [user.id]);

      // Multi-genre album filter & artist-name search & created_at sort.
      const rageAlbums = (await app.inject({ url: '/api/albums?genre=Hip-Hop&sort=created_at', headers })).json();
      assert.ok(rageAlbums.albums.some((a) => a.id === d1.album_id));
      const searchByArtist = (await app.inject({ url: '/api/search?q=Che', headers })).json();
      assert.ok(searchByArtist.albums.some((a) => a.id === d1.album_id));

      // OpenSubsonic on-the-fly transcoding on /rest/stream while /rest/download stays bit-perfect raw.
      const caps = (await app.inject({ url: '/api/stream/capabilities', headers })).json();
      const exts = (await sub('getOpenSubsonicExtensions')).openSubsonicExtensions;
      if (caps.enabled) {
        assert.ok(exts.some((e) => e.name === 'transcodeOffset'), 'expected transcodeOffset extension');
        const opusRes = await request('stream', { id: String(d1.id), format: 'opus', maxBitRate: '128' });
        assert.equal(opusRes.statusCode, 200);
        assert.equal(opusRes.headers['content-type'], 'audio/ogg');
        assert.equal(opusRes.headers['x-tunecloud-transcoded'], '1');
        assert.equal(opusRes.rawPayload.subarray(0, 4).toString('ascii'), 'OggS');

        const downloadRes = await request('download', { id: String(d1.id), format: 'opus', maxBitRate: '128' });
        assert.equal(downloadRes.statusCode, 200);
        assert.equal(downloadRes.headers['content-type'], 'audio/flac');
        assert.equal(downloadRes.headers['x-tunecloud-transcoded'], undefined);
        assert.equal(downloadRes.rawPayload.subarray(0, 4).toString('ascii'), 'fLaC');
      }

      // BUG-01: getSimilarSongs / getSimilarSongs2 work cleanly when track/artist has a non-empty genre.
      const similar1 = await sub('getSimilarSongs', { id: String(d1.id), count: '10' });
      assert.equal(similar1.status, 'ok');
      assert.ok(Array.isArray(similar1.similarSongs?.song));
      assert.ok(similar1.similarSongs.song.some((s) => s.id === String(d2.id)));
      assert.ok(!similar1.similarSongs.song.some((s) => s.id === String(d1.id)));

      const similar2 = await sub('getSimilarSongs2', { id: String(d1.artist_id), count: '10' });
      assert.equal(similar2.status, 'ok');
      assert.ok(Array.isArray(similar2.similarSongs2?.song));
      assert.ok(similar2.similarSongs2.song.some((s) => s.id === String(d1.id)));
    });
  } finally {
    delete process.env.ARTIST_IMAGE_LOOKUP;
    if (app) await app.close(); await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); await fs.rm(dir, { recursive: true, force: true });
  }
});
