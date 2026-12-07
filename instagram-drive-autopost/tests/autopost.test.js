'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEnv } = require('./gas-mock');

const MB = 1024 * 1024;

// ------------------------------------------------------------------ 初期設定・トークン

test('初期設定でシート・フォルダ・自動実行が準備される', () => {
  const env = createEnv();
  env.call('setup');
  assert.ok(env.list(), '投稿リストシート');
  assert.ok(env.settings(), '設定シート');
  assert.deepEqual(env.list().row(1).slice(0, 6), ['動画', 'キャプション（自由に書いてください）', '投稿日時（空欄なら自動）', '種類', '状態', '予定・結果']);
  assert.ok(env.drive.folderNamed('Instagram自動投稿'));
  assert.ok(env.drive.folderNamed('投稿済み'));
  assert.deepEqual(env.triggers.map((t) => t.fn).sort(), ['autoRun', 'dailyMaintenance']);
  assert.equal(env.triggers.find((t) => t.fn === 'autoRun').minutes, 10);
  assert.equal(env.setting('投稿する時刻'), '19:00');
  assert.match(env.setting('動画を入れるフォルダ'), /Instagram自動投稿/);
  assert.match(env.ui.lastAlert().body, /トークンを登録/);

  // 2回実行してもフォルダやトリガーが増えない
  env.call('setup');
  assert.equal(Object.values(env.drive.folders).filter((f) => f.name === 'Instagram自動投稿').length, 1);
  assert.equal(env.triggers.length, 2);
});

test('Instagramログインのトークンを登録できる', () => {
  const env = createEnv().ready();
  assert.equal(env.props.getProperty('IG_HOST'), 'graph.instagram.com');
  assert.equal(env.props.getProperty('IG_USER_ID'), env.ig.userId);
  assert.equal(env.setting('Instagramアカウント'), '@tutor_official');
  assert.match(env.setting('トークンの有効期限'), /2027\/02\/0\d ごろ/);
  assert.match(env.ui.lastAlert().title, /接続できました/);
});

test('Facebookログインのトークン（EAA…）も登録できる', () => {
  const env = createEnv({ ig: { token: 'EAAfacebooktoken' } });
  env.call('setup');
  env.ui.prompts.push('  EAAfacebook\ntoken  ');
  env.call('registerToken');
  assert.equal(env.props.getProperty('IG_HOST'), 'graph.facebook.com');
  assert.equal(env.props.getProperty('IG_USER_ID'), env.ig.userId);
  assert.equal(env.props.getProperty('IG_TOKEN'), 'EAAfacebooktoken');
});

test('統合ログインのトークン: me でアカウントが分かり、期限なしなら「期限なし」と表示', () => {
  const env = createEnv({ ig: { token: 'EAAunified', fbPages: false, unifiedMe: true, debugExpiresAt: 0 } });
  env.call('setup');
  env.ui.prompts.push('EAAunified');
  env.call('registerToken');
  assert.match(env.ui.lastAlert().title, /接続できました/);
  assert.equal(env.props.getProperty('IG_HOST'), 'graph.facebook.com');
  assert.equal(env.props.getProperty('IG_USER_ID'), env.ig.userId);
  assert.equal(env.setting('トークンの有効期限'), '期限なし');
  const mails = env.mails.length;
  for (let i = 0; i < 70; i++) {
    env.advanceMinutes(24 * 60);
    env.call('dailyMaintenance');
  }
  assert.equal(env.mails.length, mails, '期限なしなら期限のお知らせメールは送らない');
});

test('統合ログインのトークン: アカウントが分からないときは ID を聞いて登録できる', () => {
  const env = createEnv({ ig: { token: 'EAAsystem', fbPages: false, debugExpiresAt: 1830000000 } });
  env.call('setup');
  env.ui.prompts.push('EAAsystem');
  env.ui.prompts.push(' 17841400000000001 ');
  env.call('registerToken');
  assert.match(env.ui.lastAlert().title, /接続できました/);
  assert.equal(env.props.getProperty('IG_USER_ID'), '17841400000000001');
  assert.equal(env.setting('Instagramアカウント'), '@tutor_official');
  assert.match(env.setting('トークンの有効期限'), /^2027\/12\/\d\d ごろ/);

  env.call('testConnection');
  assert.match(env.ui.lastAlert().title, /接続OK/);

  env.drive.addVideo('a.mp4');
  env.setNow('2026-12-08T19:00:00+09:00');
  env.call('autoRun');
  assert.equal(env.ig.published.length, 1, 'そのまま投稿できる');
});

test('統合ログインのトークン: 違う ID を入れたら登録しない', () => {
  const env = createEnv({ ig: { token: 'EAAsystem', fbPages: false } });
  env.call('setup');
  env.ui.prompts.push('EAAsystem');
  env.ui.prompts.push('12345');
  env.call('registerToken');
  assert.match(env.ui.lastAlert().title, /接続できませんでした/);
  assert.equal(env.props.getProperty('IG_TOKEN'), null);
});

test('間違ったトークンは登録されない', () => {
  const env = createEnv();
  env.call('setup');
  env.ui.prompts.push('IGAAwrong');
  env.call('registerToken');
  assert.equal(env.props.getProperty('IG_TOKEN'), null);
  assert.match(env.ui.lastAlert().title, /接続できませんでした/);
  assert.match(env.ui.lastAlert().body, /期限切れ/);
});

// ------------------------------------------------------------------ 基本の流れ

test('動画を入れる → リストに追加 → 19時に投稿 → 投稿済みフォルダへ移動', () => {
  const env = createEnv({ now: '2026-12-08T10:00:00+09:00' }).ready();
  const v1 = env.drive.addVideo('eiken_tips.mp4');
  env.advanceMinutes(1);
  const v2 = env.drive.addVideo('room_tour.mov', { mime: 'video/quicktime' });
  env.drive.addVideo('memo.txt', { mime: 'text/plain' });

  env.call('autoRun');
  let rows = env.rows();
  assert.equal(rows.length, 2, '動画だけが追加される');
  assert.deepEqual(rows.map((r) => r.name), ['eiken_tips.mp4', 'room_tour.mov']);
  assert.equal(rows[0].status, '⏳ 投稿待ち');
  assert.equal(rows[0].note, '12/8(火) 19:00ごろ投稿予定');
  assert.equal(rows[1].note, '12/9(水) 19:00ごろ投稿予定');
  assert.equal(rows[0].type, 'リール');
  assert.equal(env.ig.containers && Object.keys(env.ig.containers).length, 0, 'まだ投稿しない');

  // キャプションを書く
  env.setCell(2, 2, '英検2級のコツ📚\n#英検');
  env.setSetting('いつも付ける文', '#オンライン家庭教師');

  env.setNow('2026-12-08T19:05:00+09:00');
  env.call('autoRun');
  rows = env.rows();
  assert.equal(rows[0].status, '✅ 投稿済み');
  assert.match(rows[0].note, /^投稿を見る ↗（12\/8\(火\) 19:\d\d に投稿）$/);
  assert.match(rows[0].link, /^https:\/\/www\.instagram\.com\/reel\//);
  assert.equal(rows[1].status, '⏳ 投稿待ち', '1回に1本だけ');
  assert.equal(env.ig.published.length, 1);
  const post = env.ig.published[0];
  assert.equal(post.caption, '英検2級のコツ📚\n#英検\n\n#オンライン家庭教師');
  assert.equal(post.media_type, 'REELS');
  assert.equal(post.upload_type, 'resumable');
  assert.equal(post.share_to_feed, 'true');
  assert.equal(env.ig.containers[post.mediaId.replace('media', '')].bytes, v1.size, '動画が直接アップロードされた');
  assert.equal(v1.parent.name, '投稿済み');
  assert.equal(v2.parent.name, 'Instagram自動投稿');
  assert.equal(env.mails.length, 1);
  assert.match(env.mails[0].subject, /投稿しました/);
  assert.match(env.mails[0].body, /eiken_tips\.mp4/);

  // 10分後にもう一度動いても、二重投稿しない・2本目は翌日
  env.advanceMinutes(10);
  env.call('autoRun');
  assert.equal(env.ig.published.length, 1);
  assert.equal(env.rows()[1].note, '12/9(水) 19:00ごろ投稿予定');

  env.setNow('2026-12-09T19:12:00+09:00');
  env.call('autoRun');
  assert.equal(env.ig.published.length, 2);
  assert.equal(env.rows()[1].status, '✅ 投稿済み');
  assert.equal(env.ig.published[1].caption, '#オンライン家庭教師', 'キャプション空欄 → いつも付ける文だけ');
});

test('時刻の範囲（3時間）を過ぎていたら、次の日まで待つ', () => {
  const env = createEnv({ now: '2026-12-08T23:00:00+09:00' }).ready();
  env.drive.addVideo('late.mp4');
  env.call('autoRun');
  assert.equal(env.ig.published.length, 0);
  assert.equal(env.rows()[0].note, '12/9(水) 19:00ごろ投稿予定');
});

test('19時台に動画を入れたら、その回の投稿として投稿される', () => {
  const env = createEnv({ now: '2026-12-08T19:40:00+09:00' }).ready();
  env.drive.addVideo('now.mp4');
  env.call('autoRun');
  assert.equal(env.ig.published.length, 1);
});

test('複数の時刻・1回に2本', () => {
  const env = createEnv({ now: '2026-12-08T08:00:00+09:00' }).ready();
  env.setSetting('投稿する時刻', '12:00、19:00');
  env.setSetting('1回に投稿する本数', '2');
  for (let i = 1; i <= 5; i++) {
    env.drive.addVideo(`v${i}.mp4`);
    env.advanceMinutes(1);
  }
  env.call('autoRun');
  assert.deepEqual(env.rows().map((r) => r.note), [
    '12/8(火) 12:00ごろ投稿予定',
    '12/8(火) 12:00ごろ投稿予定',
    '12/8(火) 19:00ごろ投稿予定',
    '12/8(火) 19:00ごろ投稿予定',
    '12/9(水) 12:00ごろ投稿予定',
  ]);
  env.setNow('2026-12-08T12:03:00+09:00');
  env.call('autoRun');
  assert.equal(env.ig.published.length, 2);
});

test('投稿日時を指定した動画は、その時刻に投稿される（文字でも日付でもOK）', () => {
  const env = createEnv({ now: '2026-12-08T10:00:00+09:00' }).ready();
  env.drive.addVideo('a.mp4');
  env.advanceMinutes(1);
  env.drive.addVideo('b.mp4');
  env.call('autoRun');
  env.setCell(2, 3, env.date('2026-12-08T13:30:00+09:00'));
  env.setCell(3, 3, '2026/12/08 14:00');
  env.call('autoRun');
  assert.equal(env.rows()[0].note, '12/8(火) 13:30 に投稿予定');
  assert.equal(env.rows()[1].note, '12/8(火) 14:00 に投稿予定');

  env.setNow('2026-12-08T13:31:00+09:00');
  env.call('autoRun');
  assert.equal(env.ig.published.length, 1);
  assert.equal(env.rows()[0].status, '✅ 投稿済み');
  env.setNow('2026-12-08T14:01:00+09:00');
  env.call('autoRun');
  assert.equal(env.ig.published.length, 2);
});

test('「すぐ」設定: 動画を入れて5分以上たってから投稿', () => {
  const env = createEnv({ now: '2026-12-08T03:00:00+09:00' }).ready();
  env.setSetting('投稿する時刻', 'すぐ');
  env.drive.addVideo('quick.mp4');
  env.call('autoRun');
  assert.equal(env.ig.published.length, 0, 'キャプションを書く時間を残す');
  assert.match(env.rows()[0].note, /まもなく投稿/);
  env.setCell(2, 2, 'すぐ投稿 #test');
  env.advanceMinutes(10);
  env.call('autoRun');
  assert.equal(env.ig.published.length, 1);
  assert.equal(env.ig.published[0].caption, 'すぐ投稿 #test');
});

test('ストーリーズにはキャプションを送らない', () => {
  const env = createEnv({ now: '2026-12-08T19:00:00+09:00' }).ready();
  env.drive.addVideo('story.mp4');
  env.call('checkNow'); // リストに追加 → 19:00 の回なので投稿もされる
  assert.equal(env.ig.published.length, 1);

  const env2 = createEnv({ now: '2026-12-08T10:00:00+09:00' }).ready();
  env2.drive.addVideo('story.mp4');
  env2.call('autoRun');
  env2.setCell(2, 4, 'ストーリーズ');
  env2.setCell(2, 2, 'これは送られない');
  env2.setNow('2026-12-08T19:01:00+09:00');
  env2.call('autoRun');
  const p = env2.ig.published[0];
  assert.equal(p.media_type, 'STORIES');
  assert.equal(p.caption, undefined);
  assert.equal(p.share_to_feed, undefined);
});

// ------------------------------------------------------------------ トライアルリール

test('トライアルリール: フォロワー以外に表示（フォロワーへの公開は手動）', () => {
  const env = createEnv({ now: '2026-12-08T10:00:00+09:00' }).ready();
  env.drive.addVideo('trial.mp4');
  env.call('autoRun');
  assert.equal(env.rows()[0].type, 'リール', '最初はふつうのリール');
  env.setCell(2, 4, 'トライアルリール');
  env.setCell(2, 2, 'お試し投稿 #英検');
  env.setNow('2026-12-08T19:02:00+09:00');
  env.call('autoRun');
  const p = env.ig.published[0];
  assert.equal(p.media_type, 'REELS');
  assert.equal(p.trial_params, '{"graduation_strategy":"MANUAL"}');
  assert.equal(p.share_to_feed, undefined, 'トライアルリールにはフィード共有を付けない');
  assert.equal(p.caption, 'お試し投稿 #英検');
  assert.match(env.rows()[0].note, /トライアルリールとして 12\/8\(火\) 19:0\d に投稿/);
  assert.match(env.mails[0].body, /trial\.mp4（トライアルリール）/);
});

test('トライアルリール: 「自動」なら反応が良いときにフォロワーにも公開（SS_PERFORMANCE）', () => {
  const env = createEnv({ now: '2026-12-08T19:00:00+09:00' }).ready();
  env.setSetting('トライアルリールの公開', '自動');
  env.setSetting('新しい動画の種類', 'トライアルリール');
  env.drive.addVideo('a.mp4');
  env.call('autoRun');
  assert.equal(env.rows()[0].type, 'トライアルリール', '新しい動画の種類の設定が使われる');
  assert.equal(env.ig.published[0].trial_params, '{"graduation_strategy":"SS_PERFORMANCE"}');
});

test('トライアルリール: ドライブのリンク経由でも同じ設定で投稿される', () => {
  const env = createEnv({ now: '2026-12-08T19:00:00+09:00', ig: { resumableSupported: false } }).ready();
  env.setSetting('新しい動画の種類', 'トライアルリール');
  env.drive.addVideo('a.mp4');
  env.call('autoRun');
  const p = env.ig.published[0];
  assert.ok(p.video_url);
  assert.equal(p.trial_params, '{"graduation_strategy":"MANUAL"}');
});

test('「新しい動画の種類」が読めない値なら、ふつうのリールにする', () => {
  const env = createEnv({ now: '2026-12-08T10:00:00+09:00' }).ready();
  env.setSetting('新しい動画の種類', 'おためし');
  env.drive.addVideo('a.mp4');
  env.call('autoRun');
  assert.equal(env.rows()[0].type, 'リール');
});

test('前のバージョンで作ったシートにも、新しい設定項目が自動で追加される', () => {
  const env = createEnv({ now: '2026-12-08T10:00:00+09:00' }).ready();
  // 古いバージョンの状態を再現: 新しい2項目がなく、バージョン記録もない
  const sheet = env.settings();
  const old = [];
  for (let r = 2; r <= sheet.getLastRow(); r++) old.push([sheet.get(r, 1), sheet.get(r, 2), sheet.get(r, 3)]);
  sheet.cells = {};
  sheet.set(1, 1, '項目');
  old.filter((r) => r[0] !== '新しい動画の種類' && r[0] !== 'トライアルリールの公開').forEach((r, i) => r.forEach((v, c) => sheet.set(i + 2, c + 1, v)));
  env.props.deleteProperty('SHEET_VERSION');
  assert.throws(() => env.settingRow('トライアルリールの公開'));

  env.call('autoRun');
  assert.equal(env.setting('新しい動画の種類'), 'リール');
  assert.equal(env.setting('トライアルリールの公開'), '手動');
  assert.equal(env.setting('Instagramアカウント'), '@tutor_official', '既存の値はそのまま');
  const rowsBefore = sheet.getLastRow();
  env.call('autoRun');
  assert.equal(sheet.getLastRow(), rowsBefore, '2回目以降は追加しない');
});

// ------------------------------------------------------------------ URL からの取り込み

const RAW = 'https://raw.githubusercontent.com/owner/repo/branch/reels/';
function importSheet(env) {
  const sh = env.ss.getSheetByName('取り込み予定');
  const out = [];
  for (let r = 2; r <= sh.getLastRow(); r++) out.push({ url: sh.get(r, 1), name: sh.get(r, 2), caption: sh.get(r, 3), date: sh.get(r, 4), type: sh.get(r, 5), status: sh.get(r, 6) });
  return out;
}

test('JSON を置くと取り込み予定になり、投稿日時が近いものからキャプション付きで投稿リストに入る', () => {
  const env = createEnv({ now: '2026-12-07T14:20:00+09:00' }).ready();
  env.ig.remoteFiles[RAW + 'a.mp4'] = { size: 15 * 1024 * 1024 };
  env.ig.remoteFiles[RAW + 'b.mp4'] = { size: 16 * 1024 * 1024 };
  env.ig.remoteFiles[RAW + 'c.mp4'] = { size: 16 * 1024 * 1024 };
  env.drive.addJson('schedule.json', [
    { url: RAW + 'a.mp4', file: '02_a.mp4', caption: '=最初の動画 #英検', date: '2026/12/07 14:30', type: 'トライアルリール' },
    { url: RAW + 'b.mp4', file: '03_b.mp4', caption: '二本目', date: '2026/12/07 15:00', type: 'トライアルリール' },
    { url: RAW + 'c.mp4', file: '99_c.mp4', caption: '元日', date: '2027/01/01 19:00', type: 'トライアルリール' },
    { url: RAW + 'missing.mp4', file: '04_d.mp4', caption: 'まだない', date: '2026/12/07 15:30', type: 'トライアルリール' },
  ]);
  env.call('autoRun');

  const imp = importSheet(env);
  assert.equal(imp.length, 4);
  assert.match(imp[0].status, /取り込み済み/);
  assert.match(imp[1].status, /取り込み済み/);
  assert.equal(imp[2].status, '', '元日の分はまだ取り込まない');
  assert.match(imp[3].status, /まだ見つかりません/);
  const json = Object.values(env.drive.files).find((f) => /schedule\.json/.test(f.name));
  assert.match(json.name, /^読み込み済み_/);
  assert.equal(json.parent.name, '投稿済み', '読み込んだ JSON は片付ける');

  let rows = env.rows();
  assert.equal(rows.length, 2, 'フォルダの同期で二重に並ばない');
  assert.equal(rows[0].caption, '=最初の動画 #英検');
  assert.equal(rows[0].type, 'トライアルリール');
  assert.equal(rows[0].date, '2026/12/07 14:30');
  const f = env.drive.getFileById(rows[0].fileId);
  assert.equal(f.name, '02_a.mp4');
  assert.equal(f.mime, 'video/mp4');
  assert.equal(env.ig.published.length, 0, 'まだ投稿時刻ではない');

  env.setNow('2026-12-07T14:31:00+09:00');
  env.call('autoRun');
  assert.equal(env.ig.published.length, 1);
  assert.equal(env.ig.published[0].caption, '=最初の動画 #英検');
  assert.equal(env.ig.published[0].trial_params, '{"graduation_strategy":"MANUAL"}');

  // 後からアップロードされた動画は次のチェックで取り込まれる
  env.ig.remoteFiles[RAW + 'missing.mp4'] = { size: 10 * 1024 * 1024 };
  env.advanceMinutes(10);
  env.call('autoRun');
  assert.match(importSheet(env)[3].status, /取り込み済み/);
  assert.equal(env.rows().length, 3);

  // 元日の12時間前になったら取り込む
  env.setNow('2027-01-01T08:00:00+09:00');
  env.call('autoRun');
  assert.match(importSheet(env)[2].status, /取り込み済み/);
});

test('取り込みは1回に3本まで、日時の読めない行は印を付ける', () => {
  const env = createEnv({ now: '2026-12-07T14:00:00+09:00' }).ready();
  const list = [];
  for (let i = 0; i < 5; i++) {
    env.ig.remoteFiles[RAW + i + '.mp4'] = {};
    list.push({ url: RAW + i + '.mp4', file: i + '.mp4', caption: 'c' + i, date: '2026/12/07 2' + i + ':00' });
  }
  list.push({ url: RAW + 'x.mp4', file: 'x.mp4', caption: 'x', date: 'あした' });
  env.drive.addJson('more.json', list);
  env.call('autoRun');
  assert.equal(env.rows().length, 3);
  assert.equal(env.rows()[0].type, 'リール', '種類が空なら「新しい動画の種類」');
  assert.match(importSheet(env)[5].status, /読み取れません/);
  env.advanceMinutes(10);
  env.call('autoRun');
  assert.equal(env.rows().length, 5);
});

test('壊れた JSON は読み込まずに片付けて知らせる', () => {
  const env = createEnv({ now: '2026-12-07T14:00:00+09:00' }).ready();
  env.drive.addJson('broken.json', '{not json');
  env.call('autoRun');
  const f = Object.values(env.drive.files).find((x) => /broken/.test(x.name));
  assert.match(f.name, /^読み込めません_/);
  assert.equal(env.ss.getSheetByName('取り込み予定'), null);
  assert.equal(env.rows().length, 0);
});

// ------------------------------------------------------------------ アップロード方法の切り替え

test('直接アップロードが使えないときは、Google ドライブのリンク経由に自動で切り替える', () => {
  const env = createEnv({ now: '2026-12-08T19:00:00+09:00', ig: { resumableSupported: false } }).ready();
  const v = env.drive.addVideo('a.mp4');
  env.call('autoRun');
  assert.equal(env.ig.published.length, 1);
  assert.match(env.ig.published[0].video_url, /^https:\/\/drive\.usercontent\.google\.com\/download\?id=file\d+&export=download&confirm=t$/);
  assert.equal(v.access, 'PRIVATE', '投稿後は共有を元に戻す');
  assert.equal(env.props.getProperty('UPLOAD_METHOD'), 'link');

  // 次からはリンク経由を先に試す（直接アップロードを試さない）
  env.drive.addVideo('b.mp4');
  env.setNow('2026-12-09T19:00:00+09:00');
  const before = env.ig.calls.length;
  env.call('autoRun');
  const tried = env.ig.calls.slice(before).filter((c) => c.path.endsWith('/media'));
  assert.equal(tried.length, 1);
  assert.ok(tried[0].params.video_url);
  assert.equal(env.ig.published.length, 2);
});

test('50MBを超える動画はリンク経由で渡す', () => {
  const env = createEnv({ now: '2026-12-08T19:00:00+09:00' }).ready();
  env.drive.addVideo('big.mp4', { size: 120 * MB });
  env.call('autoRun');
  assert.equal(env.ig.published.length, 1);
  assert.ok(env.ig.published[0].video_url);
  assert.ok(!env.ig.calls.some((c) => c.host === 'rupload.facebook.com'));
});

test('どちらの方法も失敗したら、理由を表示して再試行 → 3回で停止・メール', () => {
  const env = createEnv({ now: '2026-12-08T19:00:00+09:00', ig: { resumableSupported: false, linkFetchWorks: false } }).ready();
  const v = env.drive.addVideo('big.mp4', { size: 80 * MB });
  env.call('autoRun');
  let row = env.rows()[0];
  assert.equal(row.status, '⚠ 再試行待ち');
  assert.match(row.note, /1\/3回目/);
  assert.match(row.note, /Media download has failed/);
  assert.equal(v.access, 'PRIVATE', '失敗しても共有を元に戻す');

  env.advanceMinutes(10);
  env.call('autoRun');
  assert.equal(env.state(v.id).attempts, 1, '30分たつまでは再試行しない');
  env.advanceMinutes(25);
  env.call('autoRun');
  assert.equal(env.state(v.id).attempts, 2);
  env.advanceMinutes(65);
  env.call('autoRun');
  row = env.rows()[0];
  assert.equal(row.status, '❌ 停止中');
  assert.match(row.note, /選んだ行をやり直す/);
  assert.match(row.note, /50MB 以下/);
  const failMail = env.mails.find((m) => /投稿できなかった/.test(m.subject));
  assert.ok(failMail);
  assert.match(failMail.body, /big\.mp4/);

  // 停止中はもう試さない
  const containerCalls = () => env.ig.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/media')).length;
  const before = containerCalls();
  env.advanceMinutes(120);
  env.call('autoRun');
  assert.equal(containerCalls(), before);
  assert.equal(env.state(v.id).attempts, 3);

  // 「やり直す」で投稿待ちに戻る
  env.ss.active = env.list();
  env.list().setActiveRows(2, 1);
  env.call('retrySelectedRows');
  assert.deepEqual(env.state(v.id), {});
  assert.equal(env.rows()[0].status, '⏳ 投稿待ち');
});

test('共有設定を変えられない場合（会社のアカウントなど）は、わかるエラーになる', () => {
  const env = createEnv({ now: '2026-12-08T19:00:00+09:00', ig: { resumableSupported: false } }).ready();
  env.drive.addVideo('a.mp4', { sharingLocked: true });
  env.call('autoRun');
  assert.match(env.rows()[0].note, /共有設定を変更する権限がありません/);
});

// ------------------------------------------------------------------ 途中で止まった場合

test('Instagram 側の処理が長引いたら、次のチェックで続きから（新しくアップロードしない）', () => {
  const env = createEnv({ now: '2026-12-08T19:00:00+09:00', ig: { processingPolls: 100 } }).ready();
  const v = env.drive.addVideo('slow.mp4');
  env.call('autoRun');
  assert.equal(env.rows()[0].status, '🔄 処理中');
  assert.equal(env.ig.published.length, 0);
  assert.equal(Object.keys(env.ig.containers).length, 1);

  env.ig.processingPolls = 0;
  env.advanceMinutes(10);
  env.call('autoRun');
  assert.equal(env.ig.published.length, 1);
  assert.equal(Object.keys(env.ig.containers).length, 1, 'コンテナは作り直さない');
  assert.equal(env.state(v.id).attempts, 1);
  assert.equal(env.rows()[0].status, '✅ 投稿済み');
});

test('前回、投稿は成功したのに記録前に止まった場合も、二重投稿しない', () => {
  const env = createEnv({ now: '2026-12-08T19:00:00+09:00', ig: { processingPolls: 0 } }).ready();
  const v = env.drive.addVideo('a.mp4');
  env.call('checkNow'); // 一覧に追加 + 投稿
  assert.equal(env.ig.published.length, 1);
  // 記録を「処理中」に巻き戻して、止まった状況を再現
  const st = env.state(v.id);
  env.props.setProperty('st_' + v.id, JSON.stringify(Object.assign(st, { status: 'processing' })));
  v.moveTo(env.drive.folderNamed('Instagram自動投稿'));
  env.advanceMinutes(10);
  env.call('autoRun');
  assert.equal(env.ig.published.length, 1);
  assert.equal(env.state(v.id).status, 'published');
});

test('公開の直前で一時的なエラーが出ても、自動で再試行して投稿できる', () => {
  const env = createEnv({ now: '2026-12-08T19:00:00+09:00', ig: { processingPolls: 0 } }).ready();
  env.drive.addVideo('a.mp4');
  env.ig.failNextPublish = { status: 500, code: 2, message: 'Service temporarily unavailable' };
  env.call('autoRun');
  assert.equal(env.ig.published.length, 1);
  assert.equal(env.rows()[0].status, '✅ 投稿済み');
});

// ------------------------------------------------------------------ トークン

test('トークンが無効になったら、動画の失敗回数を増やさず、メールは1日1回', () => {
  const env = createEnv({ now: '2026-12-08T19:00:00+09:00' }).ready();
  const v = env.drive.addVideo('a.mp4');
  env.ig.token = 'IGAAchanged'; // 期限切れ
  env.call('autoRun');
  assert.equal(env.ig.published.length, 0);
  assert.ok(!env.state(v.id).attempts, '失敗回数は増えない');
  const authMails = () => env.mails.filter((m) => /接続できません/.test(m.subject));
  assert.equal(authMails().length, 1);
  env.advanceMinutes(10);
  env.call('autoRun');
  assert.equal(authMails().length, 1, '同じお知らせは1日1回');

  // 新しいトークンを登録すれば、そのまま投稿される
  env.ui.prompts.push('IGAAchanged');
  env.call('registerToken');
  env.advanceMinutes(10);
  env.call('autoRun');
  assert.equal(env.ig.published.length, 1);
});

test('トークン未登録でも、リストへの追加と予定表示はできる', () => {
  const env = createEnv({ now: '2026-12-08T19:00:00+09:00' });
  env.call('setup');
  env.drive.addVideo('a.mp4');
  env.call('checkNow');
  assert.equal(env.rows().length, 1);
  assert.match(env.ui.lastAlert().body, /トークンが未登録/);
});

test('トークンは1週間ごとに自動で更新される（Instagramログイン）', () => {
  const env = createEnv().ready();
  const first = env.props.getProperty('IG_TOKEN');
  env.advanceMinutes(60 * 24 * 3);
  env.call('dailyMaintenance');
  assert.equal(env.props.getProperty('IG_TOKEN'), first, '3日目はまだ更新しない');
  env.advanceMinutes(60 * 24 * 5);
  env.call('dailyMaintenance');
  assert.notEqual(env.props.getProperty('IG_TOKEN'), first);
  assert.equal(env.props.getProperty('IG_TOKEN'), env.ig.token);
  assert.match(env.setting('トークンの有効期限'), /2027\/02\/\d\d ごろ（毎週自動で延長されます）/);
});

// ------------------------------------------------------------------ 入力の間違い

test('キャプションのハッシュタグが多すぎる・日時が読めない → 要修正（投稿しない）', () => {
  const env = createEnv({ now: '2026-12-08T10:00:00+09:00' }).ready();
  env.drive.addVideo('a.mp4');
  env.advanceMinutes(1);
  env.drive.addVideo('b.mp4');
  env.call('autoRun');
  env.setCell(2, 2, Array.from({ length: 31 }, (_, i) => '#tag' + i).join(' '));
  env.setCell(3, 3, 'あした');
  env.setNow('2026-12-08T19:01:00+09:00');
  env.call('autoRun');
  const rows = env.rows();
  assert.equal(rows[0].status, '✏ 要修正');
  assert.match(rows[0].note, /ハッシュタグが多すぎます（31個/);
  assert.equal(rows[1].status, '✏ 要修正');
  assert.match(rows[1].note, /投稿日時が読み取れません/);
  assert.equal(env.ig.published.length, 0);

  // 直したら次の回で投稿される
  env.setCell(2, 2, '#ok');
  env.call('autoRun');
  assert.equal(env.ig.published.length, 1);
  assert.equal(env.rows()[0].status, '✅ 投稿済み');
});

test('フォルダから動画を出したら「動画なし」、戻したら「投稿待ち」', () => {
  const env = createEnv({ now: '2026-12-08T10:00:00+09:00' }).ready();
  const v = env.drive.addVideo('a.mp4');
  env.call('autoRun');
  const other = env.drive.createFolder('別のフォルダ');
  v.moveTo(other);
  env.call('autoRun');
  assert.equal(env.rows()[0].status, '🗑 動画なし');
  v.moveTo(env.drive.folderNamed('Instagram自動投稿'));
  env.call('autoRun');
  assert.equal(env.rows()[0].status, '⏳ 投稿待ち');
  assert.equal(env.rows()[0].note, '12/8(火) 19:00ごろ投稿予定');
});

test('行を消しても、フォルダに動画があれば次のチェックで戻る（投稿済みは戻らない）', () => {
  const env = createEnv({ now: '2026-12-08T19:00:00+09:00' }).ready();
  const posted = env.drive.addVideo('posted.mp4');
  env.call('autoRun');
  assert.equal(env.ig.published.length, 1);
  // 投稿済みの動画を誤ってフォルダに戻し、リストの行も消してしまった
  posted.moveTo(env.drive.folderNamed('Instagram自動投稿'));
  env.list().cells = {};
  env.list().set(1, 1, '動画');
  env.advanceMinutes(10);
  env.call('autoRun');
  assert.equal(env.rows().length, 0, '投稿済みの動画はリストに戻さない');
  assert.equal(env.ig.published.length, 1);
});

test('選んだ行を今すぐ投稿', () => {
  const env = createEnv({ now: '2026-12-08T10:00:00+09:00' }).ready();
  env.drive.addVideo('a.mp4');
  env.advanceMinutes(1);
  env.drive.addVideo('b.mp4');
  env.call('autoRun');
  env.ss.active = env.list();
  env.list().setActiveRows(3, 1);
  env.call('postSelectedNow');
  assert.equal(env.ig.published.length, 1);
  assert.equal(env.rows()[1].status, '✅ 投稿済み');
  assert.equal(env.rows()[0].status, '⏳ 投稿待ち');
  assert.match(env.ui.lastAlert().body, /投稿した動画: 1 件/);
});

test('一時停止と再開', () => {
  const env = createEnv().ready();
  env.call('pauseAutoPost');
  assert.equal(env.triggers.length, 0);
  assert.equal(env.setting('自動投稿'), '停止中');
  env.call('resumeAutoPost');
  assert.equal(env.triggers.length, 2);
  assert.match(env.setting('自動投稿'), /動作中/);
});

test('投稿数の上限（24時間で100件）に達していたら投稿しない', () => {
  const env = createEnv({ now: '2026-12-08T19:00:00+09:00', ig: { quotaUsage: 100 } }).ready();
  env.drive.addVideo('a.mp4');
  env.call('checkNow');
  assert.equal(env.ig.published.length, 0);
  assert.match(env.ui.lastAlert().body, /上限/);
});

// ------------------------------------------------------------------ 小さな関数

test('投稿する時刻の読み取り', () => {
  const env = createEnv();
  const parse = (v) => JSON.parse(JSON.stringify(env.call('parseSlotTimes_', v)));
  assert.deepEqual(parse('19:00'), [{ h: 19, m: 0 }]);
  assert.deepEqual(parse('１９：３０'), [{ h: 19, m: 30 }]);
  assert.deepEqual(parse('19時, 7:05'), [{ h: 7, m: 5 }, { h: 19, m: 0 }]);
  assert.deepEqual(parse('12時30分'), [{ h: 12, m: 30 }]);
  assert.equal(parse('すぐ'), 'now');
  assert.equal(env.call('parseSlotTimes_', '25:00'), null);
  assert.equal(env.call('parseSlotTimes_', '夜'), null);
  assert.equal(env.call('parseSlotTimes_', ''), null);
});

test('投稿日時の読み取り', () => {
  const env = createEnv();
  const parse = (v) => {
    const d = env.call('parseDateCell_', v, 'Asia/Tokyo');
    return d && d.toISOString();
  };
  assert.equal(parse('2026/12/10 19:00'), '2026-12-10T10:00:00.000Z');
  assert.equal(parse('2026-12-10 9:05'), '2026-12-10T00:05:00.000Z');
  assert.equal(parse('２０２６／１２／１０ １９：００'), '2026-12-10T10:00:00.000Z');
  assert.equal(parse('2026年12月10日 19時'), '2026-12-10T10:00:00.000Z');
  assert.equal(parse('2026/12/10'), '2026-12-09T15:00:00.000Z');
  assert.equal(parse('来週'), null);
});

test('エラーメッセージにトークンが含まれない', () => {
  const env = createEnv();
  assert.equal(env.call('redact_', 'failed url?access_token=SECRET123&x=1', 'SECRET123'), 'failed url?access_token=***&x=1');
});
