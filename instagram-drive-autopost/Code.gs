/**
 * =====================================================================
 *  Instagram 動画 自動投稿（Google ドライブ版）
 * =====================================================================
 *  Google ドライブのフォルダに動画を入れるだけで、Instagram に自動投稿します。
 *
 *  ・このコードは、スプレッドシートの「拡張機能 → Apps Script」に貼り付けて使います
 *  ・操作はスプレッドシート上部のメニュー「📸 Instagram自動投稿」から行います
 *  ・このコードを書き換える必要はありません（設定は「設定」シートで変更します）
 * =====================================================================
 */

const CONFIG = {
  FOLDER_NAME: 'Instagram自動投稿',
  DONE_FOLDER_NAME: '投稿済み',
  LIST_SHEET: '投稿リスト',
  SETTINGS_SHEET: '設定',
  API_VERSION: 'v25.0',
  CHECK_EVERY_MINUTES: 10, // 何分ごとにフォルダをチェックするか（1, 5, 10, 15, 30 のいずれか）
  MAX_ATTEMPTS: 3, // 失敗したときに何回まで試すか
  RETRY_DELAY_MINUTES: 30, // 失敗したあと、次に試すまでの時間
  SLOT_WINDOW_HOURS: 3, // 「投稿する時刻」から何時間以内なら投稿するか
  IMMEDIATE_DELAY_MINUTES: 5, // 「すぐ」設定のとき、リストに載ってから投稿するまでの最低時間
  DIRECT_UPLOAD_MAX_BYTES: 49 * 1024 * 1024, // 直接アップロードできる大きさ（Apps Script の上限 50MB）
  TIME_BUDGET_MS: 4 * 60 * 1000, // 1回の実行で使う最大時間（Apps Script の上限は6分）
  PROCESSING_POLL_MS: 15 * 1000,
  MAX_POSTS_PER_RUN: 3,
  CAPTION_MAX_CHARS: 2200,
  CAPTION_MAX_HASHTAGS: 30,
  TOKEN_REFRESH_DAYS: 7,
  IMPORT_SHEET: '取り込み予定',
  IMPORT_AHEAD_HOURS: 12, // 投稿日時の何時間前から動画を取り込むか
  IMPORT_PER_RUN: 3, // 1回のチェックで取り込む本数
  IMPORT_MAX_BYTES: 50 * 1024 * 1024, // Apps Script で受け取れる大きさ
};

const COL = { VIDEO: 1, CAPTION: 2, DATE: 3, TYPE: 4, STATUS: 5, NOTE: 6, FILE_ID: 7 };
const NUM_COLS = 7;
// 「取り込み予定」シート: URL の動画を投稿日時の少し前にドライブへ取り込み、キャプション付きで投稿リストに載せる
const ICOL = { URL: 1, NAME: 2, CAPTION: 3, DATE: 4, TYPE: 5, STATUS: 6 };
const IMPORT_HEADERS = ['動画のURL', 'ファイル名', 'キャプション', '投稿日時', '種類', '取り込み状況'];
const IMPORT_DONE = '✅ 取り込み済み';
const HEADERS = ['動画', 'キャプション（自由に書いてください）', '投稿日時（空欄なら自動）', '種類', '状態', '予定・結果', 'ファイルID'];
const TYPE_REELS = 'リール';
const TYPE_TRIAL = 'トライアルリール';
const TYPE_STORIES = 'ストーリーズ';
const TYPE_OPTIONS = [TYPE_REELS, TYPE_TRIAL, TYPE_STORIES];
const SHEET_VERSION = 2; // シートの形を変えたら上げる（古いシートに新しい項目を追加するため）

const STATUS = {
  PENDING: '⏳ 投稿待ち',
  PROCESSING: '🔄 処理中',
  PUBLISHED: '✅ 投稿済み',
  RETRY: '⚠ 再試行待ち',
  FAILED: '❌ 停止中',
  INVALID: '✏ 要修正',
  MISSING: '🗑 動画なし',
};

const SETTING = {
  FOLDER: '動画を入れるフォルダ',
  TIMES: '投稿する時刻',
  PER_SLOT: '1回に投稿する本数',
  FOOTER: 'いつも付ける文',
  DEFAULT_TYPE: '新しい動画の種類',
  TRIAL: 'トライアルリールの公開',
  MAIL: '通知メール',
  ACCOUNT: 'Instagramアカウント',
  TOKEN_EXPIRES: 'トークンの有効期限',
  RUNNING: '自動投稿',
};

const SETTING_ROWS = [
  [SETTING.FOLDER, '', 'このフォルダに動画を入れると、自動で「投稿リスト」に追加されます（初期設定で自動作成）'],
  [SETTING.TIMES, '19:00', '毎日この時刻に、投稿待ちの動画を古い順に投稿します。「12:00, 19:00」のように複数OK。「すぐ」にすると動画を入れて10〜20分後に投稿'],
  [SETTING.PER_SLOT, 1, '上の時刻ごとに何本投稿するか'],
  [SETTING.FOOTER, '', 'すべてのキャプションの最後に付け足す文（例: #オンライン家庭教師 #英検）。空欄でもOK'],
  [SETTING.DEFAULT_TYPE, TYPE_REELS, 'フォルダに入れた動画の「種類」の最初の値。「リール」「トライアルリール」「ストーリーズ」のどれか（あとから行ごとに変更できます）'],
  [
    SETTING.TRIAL,
    '手動',
    'トライアルリールは、まずフォロワー以外にだけ表示されます。「手動」: フォロワーにも公開するかは Instagram アプリで自分で決める／「自動」: 反応が良ければ Instagram が自動でフォロワーにも公開',
  ],
  [SETTING.MAIL, '投稿とエラー', '「投稿とエラー」「エラーのみ」「送らない」のどれか'],
  [SETTING.ACCOUNT, '（未登録）', 'メニュー「② Instagramのトークンを登録」で自動的に入ります'],
  [SETTING.TOKEN_EXPIRES, '', '自動で更新されます（何もしなくてOK）'],
  [SETTING.RUNNING, '停止中', 'メニューから「一時停止」「再開」できます'],
];

const PROP = {
  TOKEN: 'IG_TOKEN',
  HOST: 'IG_HOST',
  USER_ID: 'IG_USER_ID',
  USERNAME: 'IG_USERNAME',
  TOKEN_SAVED_AT: 'IG_TOKEN_SAVED_AT',
  TOKEN_EXPIRES_AT: 'IG_TOKEN_EXPIRES_AT',
  FOLDER_ID: 'FOLDER_ID',
  DONE_FOLDER_ID: 'DONE_FOLDER_ID',
  UPLOAD_METHOD: 'UPLOAD_METHOD',
  LAST_SLOT: 'LAST_SLOT',
  AUTH_ALERT_AT: 'AUTH_ALERT_AT',
  SHEET_VERSION: 'SHEET_VERSION',
  STATE_PREFIX: 'st_',
};

const INSTAGRAM_HOST = 'graph.instagram.com';
const FACEBOOK_HOST = 'graph.facebook.com';
const NEVER_EXPIRES = 'never';
const TRANSIENT_CODES = [1, 2, 4, 17, 32, 341, 613];
const TRANSIENT_SUBCODES = [2207027];

// =====================================================================
//  メニュー
// =====================================================================

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('📸 Instagram自動投稿')
    .addItem('① 初期設定（最初に1回だけ）', 'setup')
    .addItem('② Instagramのトークンを登録', 'registerToken')
    .addSeparator()
    .addItem('フォルダを今すぐチェック', 'checkNow')
    .addItem('選んだ行を今すぐ投稿', 'postSelectedNow')
    .addItem('選んだ行をやり直す（停止中・要修正のもの）', 'retrySelectedRows')
    .addSeparator()
    .addItem('接続テスト', 'testConnection')
    .addItem('自動投稿を一時停止', 'pauseAutoPost')
    .addItem('自動投稿を再開', 'resumeAutoPost')
    .addToUi();
}

/** ① 初期設定: シート・フォルダ・自動実行を準備する。何回実行しても大丈夫。 */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const props = PropertiesService.getScriptProperties();
  ensureListSheet_(ss);
  ensureSettingsSheet_(ss);
  upgradeSheets_(ss, props);
  const folders = ensureFolders_(props);
  setSettingLink_(ss, SETTING.FOLDER, folders.queue.getUrl(), '📁 ' + folders.queue.getName() + '（クリックで開く）');
  installTriggers_();
  setSetting_(ss, SETTING.RUNNING, '動作中（' + CONFIG.CHECK_EVERY_MINUTES + '分ごとにチェック）');

  const hasToken = !!props.getProperty(PROP.TOKEN);
  SpreadsheetApp.getUi().alert(
    '✅ 初期設定が終わりました',
    'Google ドライブに「' + CONFIG.FOLDER_NAME + '」フォルダを作りました。\n' +
      '（「設定」シートのリンクから開けます）\n\n' +
      (hasToken
        ? 'あとはフォルダに動画を入れるだけです。'
        : '次に、メニュー「② Instagramのトークンを登録」を行ってください。'),
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

/** ② トークン登録 */
function registerToken() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt(
    'Instagramのトークンを登録',
    'Meta の開発者ページでコピーした「アクセストークン」を貼り付けて、OK を押してください。',
    ui.ButtonSet.OK_CANCEL
  );
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const token = String(res.getResponseText() || '').trim().replace(/\s+/g, '');
  if (!token) return;
  try {
    let account;
    try {
      account = connectAccount_(token);
    } catch (e) {
      if (!e || !e.needAccountId) throw e;
      // 新しい「統合ログイン」のトークンなどは、トークンだけではアカウントが分からないことがある
      const idRes = ui.prompt(
        'InstagramアカウントのIDを入力',
        'トークンを作った画面で、Instagram アカウント名の近くに表示されている「数字のID」を貼り付けて、OK を押してください。',
        ui.ButtonSet.OK_CANCEL
      );
      if (idRes.getSelectedButton() !== ui.Button.OK) return;
      const manualId = String(idRes.getResponseText() || '').replace(/[^0-9]/g, '');
      if (!manualId) throw new IgError('ID は数字で入力してください。');
      account = connectAccount_(token, manualId);
    }
    const props = PropertiesService.getScriptProperties();
    props.setProperties({
      [PROP.TOKEN]: token,
      [PROP.HOST]: account.host,
      [PROP.USER_ID]: account.userId,
      [PROP.USERNAME]: account.username,
      [PROP.TOKEN_SAVED_AT]: String(Date.now()),
      [PROP.TOKEN_EXPIRES_AT]: account.expiresAt === 0 ? NEVER_EXPIRES : String(account.expiresAt || Date.now() + 60 * 86400000),
    });
    props.deleteProperty(PROP.AUTH_ALERT_AT);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    ensureSettingsSheet_(ss);
    setSetting_(ss, SETTING.ACCOUNT, '@' + account.username);
    updateTokenExpiryDisplay_(ss, props);
    ui.alert(
      '✅ 接続できました',
      'Instagram アカウント「@' + account.username + '」に接続しました。' + (account.warning ? '\n\n⚠ ' + account.warning : ''),
      ui.ButtonSet.OK
    );
  } catch (e) {
    ui.alert('❌ 接続できませんでした', explainError_(e), ui.ButtonSet.OK);
  }
}

function testConnection() {
  const ui = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty(PROP.TOKEN);
  if (!token) {
    ui.alert('トークンが未登録です', 'メニュー「② Instagramのトークンを登録」を行ってください。', ui.ButtonSet.OK);
    return;
  }
  try {
    const account = connectAccount_(token, props.getProperty(PROP.USER_ID));
    let quotaText = '';
    try {
      const q = igQuota_(apiContext_());
      quotaText = '\n直近24時間の投稿数: ' + q.used + ' / ' + q.total;
    } catch (e) {
      quotaText = '\n⚠ 投稿上限を確認できませんでした: ' + explainError_(e);
    }
    ui.alert('✅ 接続OK', '@' + account.username + ' に接続できています。' + quotaText, ui.ButtonSet.OK);
  } catch (e) {
    ui.alert('❌ 接続できませんでした', explainError_(e), ui.ButtonSet.OK);
  }
}

/** フォルダを今すぐチェック（予定時刻になっているものだけ投稿） */
function checkNow() {
  const result = withLock_(function () {
    return runCycle_({});
  });
  const ui = SpreadsheetApp.getUi();
  if (!result) {
    ui.alert('ほかの処理が実行中です。少し待ってからもう一度お試しください。');
    return;
  }
  ui.alert('チェックしました', summarizeCycle_(result), ui.ButtonSet.OK);
}

/** 選んだ行を、予定時刻に関係なく今すぐ投稿する */
function postSelectedNow() {
  const ui = SpreadsheetApp.getUi();
  const rows = selectedListRows_();
  if (!rows.length) {
    ui.alert('「投稿リスト」シートで、投稿したい行を選んでから実行してください。');
    return;
  }
  const answer = ui.alert('今すぐ投稿しますか？', rows.length + ' 件の動画を今すぐ Instagram に投稿します。', ui.ButtonSet.YES_NO);
  if (answer !== ui.Button.YES) return;
  const result = withLock_(function () {
    return runCycle_({ forceRows: rows });
  });
  if (!result) {
    ui.alert('ほかの処理が実行中です。少し待ってからもう一度お試しください。');
    return;
  }
  ui.alert('結果', summarizeCycle_(result), ui.ButtonSet.OK);
}

/** 停止中・要修正の行を「投稿待ち」に戻す */
function retrySelectedRows() {
  const ui = SpreadsheetApp.getUi();
  const rows = selectedListRows_();
  if (!rows.length) {
    ui.alert('「投稿リスト」シートで、やり直したい行を選んでから実行してください。');
    return;
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(CONFIG.LIST_SHEET);
  const props = PropertiesService.getScriptProperties();
  let count = 0;
  rows.forEach(function (row) {
    const fileId = String(sheet.getRange(row, COL.FILE_ID).getValue() || '');
    if (!fileId) return;
    const state = loadState_(props, fileId);
    if (state.status === 'published') return;
    clearState_(props, fileId);
    sheet.getRange(row, COL.STATUS).setValue(STATUS.PENDING);
    sheet.getRange(row, COL.NOTE).setValue('やり直します');
    count++;
  });
  ui.alert(count + ' 件を「投稿待ち」に戻しました。（投稿済みのものは対象外です）');
}

function pauseAutoPost() {
  removeTriggers_();
  setSetting_(SpreadsheetApp.getActiveSpreadsheet(), SETTING.RUNNING, '停止中');
  SpreadsheetApp.getUi().alert('自動投稿を一時停止しました。再開するときはメニュー「自動投稿を再開」を選んでください。');
}

function resumeAutoPost() {
  installTriggers_();
  setSetting_(SpreadsheetApp.getActiveSpreadsheet(), SETTING.RUNNING, '動作中（' + CONFIG.CHECK_EVERY_MINUTES + '分ごとにチェック）');
  SpreadsheetApp.getUi().alert('自動投稿を再開しました。');
}

// =====================================================================
//  自動実行（トリガーから呼ばれる）
// =====================================================================

/** 10分ごとに自動実行される */
function autoRun() {
  withLock_(function () {
    return runCycle_({});
  });
}

/** 1日1回自動実行される: トークンの更新など */
function dailyMaintenance() {
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty(PROP.TOKEN);
  if (!token) return;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const host = props.getProperty(PROP.HOST) || INSTAGRAM_HOST;
  const savedAt = Number(props.getProperty(PROP.TOKEN_SAVED_AT) || 0);
  const ageDays = (Date.now() - savedAt) / 86400000;

  if (host === INSTAGRAM_HOST) {
    if (ageDays < CONFIG.TOKEN_REFRESH_DAYS) return;
    try {
      const res = igRefreshToken_(token);
      props.setProperties({
        [PROP.TOKEN]: res.access_token,
        [PROP.TOKEN_SAVED_AT]: String(Date.now()),
        [PROP.TOKEN_EXPIRES_AT]: String(Date.now() + Number(res.expires_in || 60 * 86400) * 1000),
      });
      updateTokenExpiryDisplay_(ss, props);
    } catch (e) {
      notifyAuthProblem_(props, e);
    }
    return;
  }

  // Facebookログインのトークンは自動更新できないので、期限が近づいたらお知らせする
  const expiresAt = Number(props.getProperty(PROP.TOKEN_EXPIRES_AT) || 0);
  const daysLeft = (expiresAt - Date.now()) / 86400000;
  if (expiresAt && daysLeft < 10 && Math.floor(daysLeft) % 3 === 0) {
    sendMail_(
      '【Instagram自動投稿】トークンの期限が近づいています',
      'Instagram のアクセストークンの有効期限まで、あと約 ' + Math.max(0, Math.floor(daysLeft)) + ' 日です。\n' +
        '新しいトークンを取得して、メニュー「② Instagramのトークンを登録」から登録し直してください。'
    );
  }
}

// =====================================================================
//  メイン処理
// =====================================================================

/**
 * 1回分の処理: フォルダの動画をリストに反映 → 予定時刻になったものを投稿 → 予定を更新
 * @param {{forceRows?: number[]}} options
 */
function runCycle_(options) {
  options = options || {};
  const ctx = loadContext_();
  try {
    loadImportFiles_(ctx);
    importDueVideos_(ctx);
  } catch (e) {
    ctx.messages.push('動画の取り込み中にエラー: ' + explainError_(e));
  }
  syncFolderToList_(ctx);
  const entries = readEntries_(ctx);

  // 投稿するものを決める
  let targets;
  let slot = null;
  if (options.forceRows && options.forceRows.length) {
    targets = entries.filter(function (e) {
      return options.forceRows.indexOf(e.row) !== -1;
    });
  } else {
    const picked = pickDueEntries_(ctx, entries);
    targets = picked.entries;
    slot = picked.slot;
  }

  if (targets.length) {
    if (!ctx.token) {
      ctx.messages.push('Instagram のトークンが未登録のため投稿できません（メニュー「② Instagramのトークンを登録」）。');
    } else {
      try {
        const quota = safeQuota_(ctx);
        let left = quota ? quota.total - quota.used : Infinity;
        for (let i = 0; i < targets.length; i++) {
          if (left <= 0) {
            ctx.messages.push('直近24時間の投稿数が上限に達したため、残りは後で投稿します。');
            break;
          }
          if (timeLeft_(ctx) < 60 * 1000) {
            ctx.messages.push('時間切れのため、残りは次回のチェックで投稿します。');
            break;
          }
          const result = processEntry_(ctx, targets[i], !!options.forceRows);
          if (result === 'published') left--;
        }
        if (slot) ctx.props.setProperty(PROP.LAST_SLOT, String(slot.getTime()));
        ctx.props.deleteProperty(PROP.AUTH_ALERT_AT);
      } catch (e) {
        if (!isAuthError_(e)) throw e;
        ctx.messages.push('Instagram に接続できませんでした: ' + explainError_(e));
        notifyAuthProblem_(ctx.props, e);
      }
    }
  }

  updateSchedulePreview_(ctx, readEntries_(ctx));
  sendCycleMail_(ctx);
  return ctx;
}

function loadContext_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureListSheet_(ss);
  ensureSettingsSheet_(ss);
  const props = PropertiesService.getScriptProperties();
  upgradeSheets_(ss, props);
  const settings = readSettings_(ss);
  const ctx = apiContext_(props);
  ctx.ss = ss;
  ctx.sheet = ss.getSheetByName(CONFIG.LIST_SHEET);
  ctx.settings = settings;
  ctx.tz = ss.getSpreadsheetTimeZone() || Session.getScriptTimeZone() || 'Asia/Tokyo';
  ctx.now = now_();
  ctx.startedMs = Date.now();
  ctx.posted = [];
  ctx.failed = [];
  ctx.messages = [];
  ctx.folders = ensureFolders_(props);
  if (ctx.folders.created) {
    setSettingLink_(ss, SETTING.FOLDER, ctx.folders.queue.getUrl(), '📁 ' + ctx.folders.queue.getName() + '（クリックで開く）');
  }
  ctx.slotTimes = parseSlotTimes_(settings[SETTING.TIMES]);
  if (ctx.slotTimes === null) {
    ctx.messages.push('「設定」シートの「投稿する時刻」が読み取れません（例: 19:00）。19:00 として動かします。');
    ctx.slotTimes = [{ h: 19, m: 0 }];
  }
  const perSlot = parseInt(settings[SETTING.PER_SLOT], 10);
  ctx.perSlot = perSlot > 0 ? Math.min(perSlot, CONFIG.MAX_POSTS_PER_RUN) : 1;
  ctx.footer = String(settings[SETTING.FOOTER] || '').trim();
  ctx.defaultType = TYPE_OPTIONS.indexOf(String(settings[SETTING.DEFAULT_TYPE] || '').trim()) !== -1 ? String(settings[SETTING.DEFAULT_TYPE]).trim() : TYPE_REELS;
  ctx.trialStrategy = String(settings[SETTING.TRIAL] || '').indexOf('自動') !== -1 ? 'SS_PERFORMANCE' : 'MANUAL';
  return ctx;
}

function apiContext_(props) {
  props = props || PropertiesService.getScriptProperties();
  return {
    props: props,
    token: props.getProperty(PROP.TOKEN),
    host: props.getProperty(PROP.HOST) || INSTAGRAM_HOST,
    userId: props.getProperty(PROP.USER_ID),
    startedMs: Date.now(),
  };
}

/** フォルダにある動画を「投稿リスト」に追加し、消えた動画に印を付ける */
function syncFolderToList_(ctx) {
  const sheet = ctx.sheet;
  const known = {};
  const lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    sheet.getRange(2, COL.STATUS, lastRow - 1, COL.FILE_ID - COL.STATUS + 1).getValues().forEach(function (r, i) {
      const fileId = String(r[COL.FILE_ID - COL.STATUS] || '');
      if (fileId) known[fileId] = { row: i + 2, status: String(r[0] || '') };
    });
  }

  const files = [];
  const inFolder = {};
  const it = ctx.folders.queue.getFiles();
  while (it.hasNext()) {
    const f = it.next();
    if (!isVideoFile_(f) || f.isTrashed()) continue;
    inFolder[f.getId()] = true;
    if (!known[f.getId()]) files.push(f);
  }
  files.sort(function (a, b) {
    return a.getDateCreated().getTime() - b.getDateCreated().getTime();
  });
  files.forEach(function (f) {
    const state = loadState_(ctx.props, f.getId());
    if (state.status === 'published') return; // 投稿済みの動画が戻ってきても再投稿しない
    const row = sheet.getLastRow() + 1;
    sheet.getRange(row, 1, 1, NUM_COLS).setValues([['', '', '', ctx.defaultType, STATUS.PENDING, '', f.getId()]]);
    sheet.getRange(row, COL.VIDEO).setFormula(videoLinkFormula_(f));
    state.addedAt = Date.now();
    saveState_(ctx.props, f.getId(), state);
  });

  Object.keys(known).forEach(function (fileId) {
    const row = known[fileId].row;
    const wasMissing = known[fileId].status === STATUS.MISSING;
    if (inFolder[fileId]) {
      // フォルダに戻ってきた動画は「投稿待ち」に戻す
      if (wasMissing) sheet.getRange(row, COL.STATUS, 1, 2).setValues([[STATUS.PENDING, '']]);
      return;
    }
    // フォルダから消えた（投稿前の）動画
    const state = loadState_(ctx.props, fileId);
    if (state.status === 'published' || state.status === 'processing' || wasMissing) return;
    sheet
      .getRange(row, COL.STATUS, 1, 2)
      .setValues([[STATUS.MISSING, 'フォルダに動画がありません（動画をフォルダに戻すと投稿待ちに戻ります）']]);
  });
}

/** シートの各行を読み取る */
function readEntries_(ctx) {
  const sheet = ctx.sheet;
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  const values = sheet.getRange(2, 1, lastRow - 1, NUM_COLS).getValues();
  const entries = [];
  values.forEach(function (v, i) {
    const fileId = String(v[COL.FILE_ID - 1] || '').trim();
    if (!fileId) return;
    const entry = {
      row: i + 2,
      fileId: fileId,
      name: String(v[COL.VIDEO - 1] || ''),
      caption: String(v[COL.CAPTION - 1] == null ? '' : v[COL.CAPTION - 1]).trim(),
      mediaType: String(v[COL.TYPE - 1] || '').indexOf('ストーリー') !== -1 ? 'STORIES' : 'REELS',
      trial: String(v[COL.TYPE - 1] || '').indexOf('トライアル') !== -1,
      trialStrategy: ctx.trialStrategy,
      statusText: String(v[COL.STATUS - 1] || ''),
      noteText: String(v[COL.NOTE - 1] || ''),
      problems: [],
      publishAt: null,
      state: loadState_(ctx.props, fileId),
    };
    const rawDate = v[COL.DATE - 1];
    if (rawDate !== '' && rawDate != null) {
      const d = parseDateCell_(rawDate, ctx.tz);
      if (d) entry.publishAt = d;
      else entry.problems.push('投稿日時が読み取れません（例: 2026/12/10 19:00）');
    }
    entry.fullCaption = buildCaption_(entry.caption, ctx.footer);
    if (entry.mediaType === 'REELS') entry.problems = entry.problems.concat(captionProblems_(entry.fullCaption));
    entries.push(entry);
  });
  return entries;
}

/** 今投稿するものを選ぶ */
function pickDueEntries_(ctx, entries) {
  const now = ctx.now.getTime();
  const resume = [];
  const retry = [];
  const dated = [];
  const auto = [];
  entries.forEach(function (e) {
    const s = e.state;
    if (s.status === 'published' || s.status === 'failed') return;
    if (e.statusText === STATUS.MISSING) return;
    if (s.status === 'processing') return resume.push(e);
    if (e.problems.length) return;
    if (s.status === 'error') {
      if (!s.nextRetryAt || s.nextRetryAt <= now) retry.push(e);
      return;
    }
    if (e.publishAt) {
      if (e.publishAt.getTime() <= now) dated.push(e);
      return;
    }
    auto.push(e);
  });
  dated.sort(function (a, b) {
    return a.publishAt.getTime() - b.publishAt.getTime();
  });

  let slot = null;
  let autoPicked = [];
  if (auto.length) {
    if (ctx.slotTimes === 'now') {
      autoPicked = auto.filter(function (e) {
        return !e.state.addedAt || now - e.state.addedAt >= CONFIG.IMMEDIATE_DELAY_MINUTES * 60000;
      });
    } else {
      slot = openSlot_(ctx);
      if (slot) autoPicked = auto.slice(0, ctx.perSlot);
    }
  }
  if (!autoPicked.length) slot = null;
  return {
    entries: resume.concat(retry, dated, autoPicked).slice(0, CONFIG.MAX_POSTS_PER_RUN),
    slot: slot,
  };
}

/**
 * 1件を投稿する。途中で止まっても、次回のチェックで続きから再開する（二重投稿しない）。
 * @return {'published'|'processing'|'error'|'failed'|'skipped'}
 */
function processEntry_(ctx, entry, forced) {
  const props = ctx.props;
  const state = loadState_(props, entry.fileId);
  if (state.status === 'published') return 'skipped';
  if (entry.problems.length) {
    setRow_(ctx, entry, STATUS.INVALID, entry.problems.join(' / '));
    return 'skipped';
  }

  let file;
  try {
    file = DriveApp.getFileById(entry.fileId);
    if (file.isTrashed()) throw new Error('trashed');
  } catch (e) {
    setRow_(ctx, entry, STATUS.MISSING, '動画ファイルが見つかりません（ゴミ箱に入っていないか確認してください）');
    return 'skipped';
  }

  try {
    // 前回の続きか確認する
    let containerId = null;
    if (state.containerId && state.uploaded) {
      const code = safeContainerStatus_(ctx, state.containerId);
      if (code === 'PUBLISHED') {
        finishPublished_(ctx, entry, file, state, null);
        return 'published';
      }
      if (code === 'FINISHED' || code === 'IN_PROGRESS') {
        containerId = state.containerId;
      } else {
        dropContainer_(file, state);
      }
    }

    if (!containerId) {
      if ((state.attempts || 0) >= CONFIG.MAX_ATTEMPTS && !forced) {
        return giveUp_(ctx, entry, file, state);
      }
      state.attempts = (state.attempts || 0) + 1;
      state.status = 'processing';
      saveState_(props, entry.fileId, state);
      setRow_(ctx, entry, STATUS.PROCESSING, '動画をアップロードしています…');
      containerId = startUpload_(ctx, file, entry, state);
    }

    const code = waitForContainer_(ctx, containerId);
    if (code === 'IN_PROGRESS') {
      state.status = 'processing';
      saveState_(props, entry.fileId, state);
      setRow_(ctx, entry, STATUS.PROCESSING, 'Instagram 側で動画を処理中です（次のチェックで続きを行います）');
      return 'processing';
    }
    restoreSharing_(file, state);
    let mediaId = null;
    if (code !== 'PUBLISHED') mediaId = igPublish_(ctx, containerId);
    finishPublished_(ctx, entry, file, state, mediaId);
    return 'published';
  } catch (e) {
    if (isAuthError_(e)) {
      // トークンの問題は動画ごとの失敗として数えない
      if (state.status === 'processing' && !state.containerId) state.attempts = Math.max(0, (state.attempts || 1) - 1);
      state.status = state.containerId ? 'processing' : 'error';
      state.lastError = explainError_(e);
      saveState_(props, entry.fileId, state);
      restoreSharing_(file, state);
      setRow_(ctx, entry, STATUS.RETRY, 'Instagram に接続できません（トークンを確認してください）');
      throw e;
    }
    return recordError_(ctx, entry, file, state, e);
  }
}

/** 動画を Instagram に渡す。直接アップロード → だめなら Google ドライブのリンク経由。 */
function startUpload_(ctx, file, entry, state) {
  const size = file.getSize();
  const preferred = ctx.props.getProperty(PROP.UPLOAD_METHOD);
  let methods = preferred === 'link' ? ['link', 'direct'] : ['direct', 'link'];
  if (size > CONFIG.DIRECT_UPLOAD_MAX_BYTES) methods = ['link'];

  const params = containerParams_(entry);
  let lastError = null;
  for (let i = 0; i < methods.length; i++) {
    const method = methods[i];
    try {
      if (method === 'direct') {
        const c = igCreateContainer_(ctx, Object.assign({ upload_type: 'resumable' }, params));
        state.containerId = c.id;
        state.uploaded = false;
        state.method = 'direct';
        saveState_(ctx.props, entry.fileId, state);
        const uri = c.uri || 'https://rupload.facebook.com/ig-api-upload/' + CONFIG.API_VERSION + '/' + c.id;
        igUpload_(ctx, uri, file.getBlob(), size);
      } else {
        backupSharing_(file, state);
        saveState_(ctx.props, entry.fileId, state);
        file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
        const url = 'https://drive.usercontent.google.com/download?id=' + file.getId() + '&export=download&confirm=t';
        const c = igCreateContainer_(ctx, Object.assign({ video_url: url }, params));
        state.containerId = c.id;
        state.method = 'link';
      }
      state.uploaded = true;
      saveState_(ctx.props, entry.fileId, state);
      ctx.props.setProperty(PROP.UPLOAD_METHOD, method);
      return state.containerId;
    } catch (e) {
      if (isAuthError_(e)) throw e;
      lastError = e;
      state.containerId = null;
      state.uploaded = false;
      if (method === 'link') restoreSharing_(file, state);
      saveState_(ctx.props, entry.fileId, state);
    }
  }
  throw lastError;
}

function containerParams_(entry) {
  const p = { media_type: entry.mediaType };
  if (entry.mediaType === 'REELS') {
    if (entry.fullCaption) p.caption = entry.fullCaption;
    if (entry.trial) {
      // トライアルリール: まずフォロワー以外に表示。フォロワーへの公開は MANUAL（自分で決める）か SS_PERFORMANCE（反応が良ければ自動）
      p.trial_params = JSON.stringify({ graduation_strategy: entry.trialStrategy || 'MANUAL' });
    } else {
      p.share_to_feed = 'true';
    }
  }
  return p;
}

function waitForContainer_(ctx, containerId) {
  while (true) {
    const s = igContainerStatus_(ctx, containerId);
    if (s.code === 'FINISHED' || s.code === 'PUBLISHED') return s.code;
    if (s.code === 'ERROR') throw containerError_('Instagram が動画を処理できませんでした: ' + (s.detail || '詳細不明'));
    if (s.code === 'EXPIRED') throw containerError_('処理の有効期限（24時間）が切れました');
    if (timeLeft_(ctx) < CONFIG.PROCESSING_POLL_MS + 60 * 1000) return 'IN_PROGRESS';
    Utilities.sleep(CONFIG.PROCESSING_POLL_MS);
  }
}

function finishPublished_(ctx, entry, file, state, mediaId) {
  let permalink = '';
  if (mediaId) {
    try {
      permalink = igPermalink_(ctx, mediaId);
    } catch (e) {
      // URL が取れなくても投稿自体は成功している
    }
  }
  restoreSharing_(file, state);
  state.status = 'published';
  state.mediaId = mediaId;
  state.permalink = permalink;
  state.publishedAt = Date.now();
  delete state.lastError;
  saveState_(ctx.props, entry.fileId, state);
  try {
    file.moveTo(ctx.folders.done);
  } catch (e) {
    // 移動できなくても、記録があるので二重投稿はしない
  }
  const when = (entry.trial ? 'トライアルリールとして ' : '') + formatDateJa_(now_(), ctx.tz) + ' に投稿';
  setRow_(ctx, entry, STATUS.PUBLISHED, permalink ? '投稿を見る ↗（' + when + '）' : when, permalink);
  ctx.posted.push({ name: entry.name + (entry.trial ? '（トライアルリール）' : ''), permalink: permalink });
}

function recordError_(ctx, entry, file, state, e) {
  state.lastError = explainError_(e);
  const size = file.getSize();
  if (size > CONFIG.DIRECT_UPLOAD_MAX_BYTES) {
    state.lastError += '（動画が ' + Math.round(size / 1048576) + 'MB あります。50MB 以下にすると直接アップロードできるので、成功しやすくなります）';
  }
  if (e.isContainerError) dropContainer_(file, state);
  if (!state.containerId) restoreSharing_(file, state);
  if ((state.attempts || 0) >= CONFIG.MAX_ATTEMPTS) {
    return giveUp_(ctx, entry, file, state);
  }
  state.status = 'error';
  state.nextRetryAt = Date.now() + CONFIG.RETRY_DELAY_MINUTES * 60000 * (state.attempts || 1);
  saveState_(ctx.props, entry.fileId, state);
  setRow_(
    ctx,
    entry,
    STATUS.RETRY,
    '失敗しました（' + state.attempts + '/' + CONFIG.MAX_ATTEMPTS + '回目）。' + formatTimeJa_(new Date(state.nextRetryAt), ctx.tz) + 'ごろ再試行します: ' + state.lastError
  );
  return 'error';
}

function giveUp_(ctx, entry, file, state) {
  state.status = 'failed';
  restoreSharing_(file, state);
  saveState_(ctx.props, entry.fileId, state);
  const msg = CONFIG.MAX_ATTEMPTS + '回失敗したため止めました。原因を直したら、行を選んでメニュー「選んだ行をやり直す」を押してください。理由: ' + (state.lastError || '不明');
  setRow_(ctx, entry, STATUS.FAILED, msg);
  ctx.failed.push({ name: entry.name, reason: state.lastError || '不明' });
  return 'failed';
}

function dropContainer_(file, state) {
  state.containerId = null;
  state.uploaded = false;
  restoreSharing_(file, state);
}

// =====================================================================
//  投稿時刻（スロット）
// =====================================================================

/** 「19:00」「12:00, 19:00」「すぐ」を読み取る。読めなければ null。 */
function parseSlotTimes_(value) {
  if (value instanceof Date) return [{ h: value.getHours(), m: value.getMinutes() }];
  const text = String(value == null ? '' : value)
    .replace(/[０-９：，、]/g, function (c) {
      return { '：': ':', '，': ',', '、': ',' }[c] || String.fromCharCode(c.charCodeAt(0) - 0xfee0);
    })
    .trim();
  if (!text) return null;
  if (/^(すぐ|今すぐ|即時|now)$/i.test(text)) return 'now';
  const times = [];
  const parts = text.split(/[,\s]+/).filter(String);
  for (let i = 0; i < parts.length; i++) {
    const m = parts[i].match(/^(\d{1,2})(?::(\d{2}))?時?$/) || parts[i].match(/^(\d{1,2})時(\d{1,2})分?$/);
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2] || 0);
    if (h > 23 || min > 59) return null;
    times.push({ h: h, m: min });
  }
  times.sort(function (a, b) {
    return a.h * 60 + a.m - (b.h * 60 + b.m);
  });
  return times.length ? times : null;
}

/** 指定した日（今日から dayOffset 日後）の h:m を、タイムゾーンを考慮した Date にする */
function dateAt_(base, dayOffset, h, m, tz) {
  const day = new Date(base.getTime() + dayOffset * 86400000);
  const ymd = Utilities.formatDate(day, tz, 'yyyy-MM-dd');
  const offset = Utilities.formatDate(day, tz, 'XXX');
  return new Date(ymd + 'T' + pad2_(h) + ':' + pad2_(m) + ':00' + (offset === 'Z' ? '+00:00' : offset));
}

/** 今が「投稿する時刻」の範囲内で、まだその回の投稿をしていなければ、その時刻を返す */
function openSlot_(ctx) {
  const now = ctx.now.getTime();
  const last = Number(ctx.props.getProperty(PROP.LAST_SLOT) || 0);
  let best = null;
  [-1, 0].forEach(function (offset) {
    ctx.slotTimes.forEach(function (t) {
      const s = dateAt_(ctx.now, offset, t.h, t.m, ctx.tz);
      const st = s.getTime();
      if (st <= now && now - st <= CONFIG.SLOT_WINDOW_HOURS * 3600000 && st > last) {
        if (!best || st > best.getTime()) best = s;
      }
    });
  });
  return best;
}

/** 次に来る投稿時刻を count 個返す（予定の表示用） */
function upcomingSlots_(ctx, count) {
  const result = [];
  const open = openSlot_(ctx);
  if (open) result.push(open);
  const now = ctx.now.getTime();
  for (let day = 0; result.length < count && day < 400; day++) {
    for (let i = 0; i < ctx.slotTimes.length && result.length < count; i++) {
      const s = dateAt_(ctx.now, day, ctx.slotTimes[i].h, ctx.slotTimes[i].m, ctx.tz);
      if (s.getTime() > now) result.push(s);
    }
  }
  return result;
}

/** 「予定・結果」欄に、いつ投稿される予定かを表示する */
function updateSchedulePreview_(ctx, entries) {
  const now = ctx.now.getTime();
  const autoEntries = [];
  entries.forEach(function (e) {
    const s = e.state;
    if (s.status === 'published' || s.status === 'failed' || s.status === 'processing' || s.status === 'error') return;
    if (e.statusText === STATUS.MISSING) return;
    if (e.problems.length) {
      setRow_(ctx, e, STATUS.INVALID, e.problems.join(' / '));
      return;
    }
    if (e.publishAt) {
      const when = e.publishAt.getTime() <= now ? 'まもなく投稿します' : formatDateJa_(e.publishAt, ctx.tz) + ' に投稿予定';
      setRow_(ctx, e, STATUS.PENDING, when);
      return;
    }
    autoEntries.push(e);
  });
  if (!autoEntries.length) return;
  if (ctx.slotTimes === 'now') {
    autoEntries.forEach(function (e) {
      setRow_(ctx, e, STATUS.PENDING, 'まもなく投稿します（キャプションを書くなら今のうちに）');
    });
    return;
  }
  const slots = upcomingSlots_(ctx, Math.ceil(autoEntries.length / ctx.perSlot));
  autoEntries.forEach(function (e, i) {
    const slot = slots[Math.floor(i / ctx.perSlot)];
    const text = slot ? formatDateJa_(slot, ctx.tz) + 'ごろ投稿予定' : '投稿待ち';
    setRow_(ctx, e, STATUS.PENDING, text);
  });
}

// =====================================================================
//  Instagram API
// =====================================================================

function IgError(message, info) {
  info = info || {};
  this.name = 'IgError';
  this.message = message;
  this.code = info.code;
  this.subcode = info.subcode;
  this.httpStatus = info.httpStatus;
  this.transient = !!info.transient;
}
IgError.prototype = Object.create(Error.prototype);
IgError.prototype.constructor = IgError;

function containerError_(message) {
  const e = new IgError(message, {});
  e.isContainerError = true;
  return e;
}

function isAuthError_(e) {
  if (!e || e.name !== 'IgError') return false;
  const c = e.code;
  return c === 102 || c === 190 || c === 10 || (typeof c === 'number' && c >= 200 && c < 300);
}

function redact_(text, token) {
  text = String(text);
  return token ? text.split(token).join('***') : text;
}

/** Instagram API を呼ぶ（一時的なエラーは自動で再試行） */
function igRequest_(ctx, method, path, params) {
  const token = ctx.token;
  const url = path.indexOf('https://') === 0 ? path : 'https://' + ctx.host + '/' + CONFIG.API_VERSION + '/' + path;
  const all = Object.assign({}, params || {}, { access_token: token });
  const options = { method: method.toLowerCase(), muteHttpExceptions: true };
  let fullUrl = url;
  if (method === 'GET') fullUrl = url + '?' + toQuery_(all);
  else options.payload = all;

  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    let error;
    try {
      const res = UrlFetchApp.fetch(fullUrl, options);
      const parsed = parseResponse_(res, token);
      if (!parsed.error) return parsed.body;
      error = parsed.error;
    } catch (e) {
      if (e && e.name === 'IgError') throw e;
      error = new IgError('通信エラー: ' + redact_(e && e.message, token), { transient: true });
    }
    lastError = error;
    if (!error.transient || attempt === 3) break;
    Utilities.sleep(5000 * attempt);
  }
  throw lastError;
}

function parseResponse_(res, token) {
  const status = res.getResponseCode();
  const text = res.getContentText();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch (e) {
    body = null;
  }
  if (status < 400 && body && !body.error) return { body: body };
  const err = body && body.error;
  if (err && typeof err === 'object') {
    let message = err.error_user_msg || err.message || '不明なエラー';
    if (err.error_user_title && message.indexOf(err.error_user_title) === -1) message = err.error_user_title + ': ' + message;
    const transient =
      !!err.is_transient || TRANSIENT_CODES.indexOf(err.code) !== -1 || TRANSIENT_SUBCODES.indexOf(err.error_subcode) !== -1 || status >= 500;
    return {
      error: new IgError(redact_(message, token) + (err.code != null ? '（code ' + err.code + '）' : ''), {
        code: err.code,
        subcode: err.error_subcode,
        httpStatus: status,
        transient: transient,
      }),
    };
  }
  return {
    error: new IgError('予期しない応答（HTTP ' + status + '）: ' + redact_(String(text).slice(0, 200), token), {
      httpStatus: status,
      transient: status >= 500 || status === 429,
    }),
  };
}

function toQuery_(obj) {
  return Object.keys(obj)
    .map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(obj[k]);
    })
    .join('&');
}

/**
 * トークンからアカウントを調べる。
 * - Instagramログイン（IG…）: graph.instagram.com
 * - Facebookログイン / 統合ログイン（EAA… など）: graph.facebook.com
 * 統合ログインのトークンでアカウントが分からないときは needAccountId 付きのエラーを投げる（ID を聞いてやり直す）。
 */
function connectAccount_(token, manualUserId) {
  const primary = token.indexOf('IG') === 0 ? INSTAGRAM_HOST : FACEBOOK_HOST;
  try {
    return connectAccountOnHost_(token, primary, manualUserId);
  } catch (e) {
    // 見た目で判断した接続先が違っていた場合に備えて、もう一方も試す
    if (!isAuthError_(e)) throw e;
    const other = primary === INSTAGRAM_HOST ? FACEBOOK_HOST : INSTAGRAM_HOST;
    try {
      return connectAccountOnHost_(token, other, manualUserId);
    } catch (e2) {
      throw e;
    }
  }
}

function connectAccountOnHost_(token, host, manualUserId) {
  const ctx = { token: token, host: host, startedMs: Date.now() };
  let userId = '';
  let username = '';
  if (host === INSTAGRAM_HOST) {
    const me = igRequest_(ctx, 'GET', 'me', { fields: 'user_id,username,account_type' });
    userId = String(me.user_id || me.id);
    username = me.username || '';
  } else {
    let firstError = null;
    const attempt = function (fn) {
      if (userId) return;
      try {
        fn();
      } catch (e) {
        if (e && e.name !== 'IgError') throw e;
        if (!firstError) firstError = e;
      }
    };
    if (manualUserId) {
      attempt(function () {
        const acc = igRequest_(ctx, 'GET', String(manualUserId), { fields: 'username' });
        userId = String(acc.id || manualUserId);
        username = acc.username || '';
      });
      if (!userId && firstError) throw firstError;
    }
    // 統合ログイン（Instagram アカウントのトークン）なら me で分かる
    attempt(function () {
      const me = igRequest_(ctx, 'GET', 'me', { fields: 'user_id,username' });
      if (me.user_id) {
        userId = String(me.user_id);
        username = me.username || '';
      }
    });
    // Facebookログイン: Facebook ページにつながった Instagram アカウント
    attempt(function () {
      const pages = igRequest_(ctx, 'GET', 'me/accounts', { fields: 'name,instagram_business_account{id,username}' });
      const page = (pages.data || []).filter(function (p) {
        return p.instagram_business_account;
      })[0];
      if (page) {
        userId = String(page.instagram_business_account.id);
        username = page.instagram_business_account.username || page.name || '';
      }
    });
    if (!userId) {
      if (firstError && isAuthError_(firstError) && firstError.code === 190) throw firstError;
      const err = new IgError('このトークンだけでは、どの Instagram アカウントか分かりませんでした。');
      err.needAccountId = true;
      throw err;
    }
  }
  ctx.userId = userId;
  let warning = '';
  try {
    igQuota_(ctx);
  } catch (e) {
    if (isAuthError_(e)) warning = '投稿の権限（instagram_business_content_publish）が付いていない可能性があります。トークンを作り直すときに投稿の権限を許可してください。';
  }
  return { host: host, userId: userId, username: username, warning: warning, expiresAt: tokenExpiresAt_(ctx) };
}

/** トークンの期限（ミリ秒）。期限なしは 0、分からなければ null */
function tokenExpiresAt_(ctx) {
  if (ctx.host !== FACEBOOK_HOST) return null;
  try {
    const info = igRequest_(ctx, 'GET', 'debug_token', { input_token: ctx.token });
    const d = info && info.data;
    if (!d || d.is_valid === false || typeof d.expires_at !== 'number') return null;
    return d.expires_at === 0 ? 0 : d.expires_at * 1000;
  } catch (e) {
    return null;
  }
}

function igCreateContainer_(ctx, params) {
  const res = igRequest_(ctx, 'POST', ctx.userId + '/media', params);
  if (!res.id) throw new IgError('Instagram から受付番号が返されませんでした');
  return res;
}

function igUpload_(ctx, uri, blob, size) {
  const options = {
    method: 'post',
    headers: { Authorization: 'OAuth ' + ctx.token, offset: '0', file_size: String(size) },
    contentType: 'application/octet-stream',
    payload: blob,
    muteHttpExceptions: true,
  };
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    let error;
    try {
      const parsed = parseResponse_(UrlFetchApp.fetch(uri, options), ctx.token);
      if (!parsed.error && parsed.body.success !== false) return;
      error = parsed.error || new IgError('アップロードに失敗しました: ' + JSON.stringify(parsed.body));
    } catch (e) {
      error = new IgError('アップロード中の通信エラー: ' + redact_(e && e.message, ctx.token), { transient: true });
    }
    lastError = error;
    if (!error.transient) break;
    Utilities.sleep(5000);
  }
  throw lastError;
}

function igContainerStatus_(ctx, containerId) {
  const res = igRequest_(ctx, 'GET', containerId, { fields: 'status_code,status' });
  return { code: String(res.status_code || ''), detail: String(res.status || '') };
}

function safeContainerStatus_(ctx, containerId) {
  try {
    return igContainerStatus_(ctx, containerId).code;
  } catch (e) {
    if (isAuthError_(e)) throw e;
    return '';
  }
}

function igPublish_(ctx, containerId) {
  const res = igRequest_(ctx, 'POST', ctx.userId + '/media_publish', { creation_id: containerId });
  if (!res.id) throw new IgError('投稿IDが返されませんでした');
  return String(res.id);
}

function igPermalink_(ctx, mediaId) {
  return igRequest_(ctx, 'GET', mediaId, { fields: 'permalink' }).permalink || '';
}

function igQuota_(ctx) {
  const res = igRequest_(ctx, 'GET', ctx.userId + '/content_publishing_limit', { fields: 'config,quota_usage' });
  const d = (res.data && res.data[0]) || {};
  return { used: Number(d.quota_usage || 0), total: Number((d.config && d.config.quota_total) || 100) };
}

function safeQuota_(ctx) {
  try {
    return igQuota_(ctx);
  } catch (e) {
    if (isAuthError_(e)) throw e;
    return null;
  }
}

function igRefreshToken_(token) {
  const ctx = { token: token, host: INSTAGRAM_HOST };
  const res = igRequest_(ctx, 'GET', 'https://' + INSTAGRAM_HOST + '/refresh_access_token', { grant_type: 'ig_refresh_token' });
  if (!res.access_token) throw new IgError('新しいトークンが返されませんでした');
  return res;
}

// =====================================================================
//  シート・フォルダ・設定
// =====================================================================

function ensureListSheet_(ss) {
  let sheet = ss.getSheetByName(CONFIG.LIST_SHEET);
  if (sheet) return sheet;
  sheet = ss.getSheets().length === 1 && ss.getSheets()[0].getLastRow() === 0 ? ss.getSheets()[0] : ss.insertSheet(CONFIG.LIST_SHEET, 0);
  sheet.setName(CONFIG.LIST_SHEET);
  sheet.getRange(1, 1, 1, NUM_COLS).setValues([HEADERS]).setFontWeight('bold').setBackground('#f3e8ff');
  sheet.setFrozenRows(1);
  sheet.setColumnWidth(COL.VIDEO, 220);
  sheet.setColumnWidth(COL.CAPTION, 360);
  sheet.setColumnWidth(COL.DATE, 170);
  sheet.setColumnWidth(COL.TYPE, 100);
  sheet.setColumnWidth(COL.STATUS, 120);
  sheet.setColumnWidth(COL.NOTE, 360);
  sheet.getRange('B2:B').setWrap(true).setVerticalAlignment('top');
  sheet.getRange('F2:F').setWrap(true);
  sheet.getRange('C2:C').setNumberFormat('yyyy/mm/dd hh:mm');
  sheet
    .getRange('D2:D')
    .setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(TYPE_OPTIONS, true).build());
  sheet.hideColumns(COL.FILE_ID);
  return sheet;
}

/** 前のバージョンで作ったシートに、新しい選択肢や設定項目を追加する（1回だけ） */
function upgradeSheets_(ss, props) {
  if (Number(props.getProperty(PROP.SHEET_VERSION) || 0) >= SHEET_VERSION) return;
  ss.getSheetByName(CONFIG.LIST_SHEET)
    .getRange('D2:D')
    .setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(TYPE_OPTIONS, true).build());
  const sheet = ss.getSheetByName(CONFIG.SETTINGS_SHEET);
  const last = sheet.getLastRow();
  const labels = last >= 2 ? sheet.getRange(2, 1, last - 1, 1).getValues().map(function (r) {
    return String(r[0]).trim();
  }) : [];
  SETTING_ROWS.forEach(function (r) {
    if (labels.indexOf(r[0]) !== -1) return;
    const row = sheet.getLastRow() + 1;
    sheet.getRange(row, 2).setNumberFormat('@');
    sheet.getRange(row, 1, 1, 3).setValues([r]);
  });
  props.setProperty(PROP.SHEET_VERSION, String(SHEET_VERSION));
}

function ensureSettingsSheet_(ss) {
  let sheet = ss.getSheetByName(CONFIG.SETTINGS_SHEET);
  if (sheet) return sheet;
  sheet = ss.insertSheet(CONFIG.SETTINGS_SHEET);
  sheet.getRange(1, 1, 1, 3).setValues([['項目', '設定', '説明']]).setFontWeight('bold').setBackground('#f3e8ff');
  sheet.getRange(2, 2, SETTING_ROWS.length, 1).setNumberFormat('@'); // 「19:00」が時刻の値に変換されないように
  sheet.getRange(2, 1, SETTING_ROWS.length, 3).setValues(SETTING_ROWS);
  sheet.setColumnWidth(1, 180);
  sheet.setColumnWidth(2, 260);
  sheet.setColumnWidth(3, 520);
  sheet.getRange('C2:C').setWrap(true).setFontColor('#666666');
  sheet.setFrozenRows(1);
  return sheet;
}

function readSettings_(ss) {
  const sheet = ss.getSheetByName(CONFIG.SETTINGS_SHEET);
  const result = {};
  SETTING_ROWS.forEach(function (r) {
    result[r[0]] = r[1];
  });
  if (!sheet || sheet.getLastRow() < 2) return result;
  sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues().forEach(function (r) {
    const key = String(r[0] || '').trim();
    if (key) result[key] = r[1];
  });
  return result;
}

function findSettingRow_(ss, label) {
  const sheet = ensureSettingsSheet_(ss);
  const last = sheet.getLastRow();
  const labels = last >= 2 ? sheet.getRange(2, 1, last - 1, 1).getValues() : [];
  for (let i = 0; i < labels.length; i++) {
    if (String(labels[i][0]).trim() === label) return { sheet: sheet, row: i + 2 };
  }
  const row = last + 1;
  sheet.getRange(row, 1).setValue(label);
  return { sheet: sheet, row: row };
}

function setSetting_(ss, label, value) {
  const s = findSettingRow_(ss, label);
  s.sheet.getRange(s.row, 2).setValue(value);
}

function setSettingLink_(ss, label, url, text) {
  const s = findSettingRow_(ss, label);
  s.sheet.getRange(s.row, 2).setFormula('=HYPERLINK("' + url + '","' + String(text).replace(/"/g, '""') + '")');
}

function updateTokenExpiryDisplay_(ss, props) {
  if (props.getProperty(PROP.TOKEN_EXPIRES_AT) === NEVER_EXPIRES) {
    setSetting_(ss, SETTING.TOKEN_EXPIRES, '期限なし');
    return;
  }
  const expiresAt = Number(props.getProperty(PROP.TOKEN_EXPIRES_AT) || 0);
  if (!expiresAt) return;
  const tz = ss.getSpreadsheetTimeZone() || 'Asia/Tokyo';
  const host = props.getProperty(PROP.HOST);
  const note = host === INSTAGRAM_HOST ? '（毎週自動で延長されます）' : '（期限が近づいたらメールでお知らせします）';
  setSetting_(ss, SETTING.TOKEN_EXPIRES, Utilities.formatDate(new Date(expiresAt), tz, 'yyyy/MM/dd') + ' ごろ' + note);
}

function ensureFolders_(props) {
  let queue = null;
  let created = false;
  const id = props.getProperty(PROP.FOLDER_ID);
  if (id) {
    try {
      queue = DriveApp.getFolderById(id);
      if (queue.isTrashed()) queue = null;
    } catch (e) {
      queue = null;
    }
  }
  if (!queue) {
    queue = DriveApp.createFolder(CONFIG.FOLDER_NAME);
    created = true;
    props.setProperty(PROP.FOLDER_ID, queue.getId());
    props.deleteProperty(PROP.DONE_FOLDER_ID);
  }
  let done = null;
  const doneId = props.getProperty(PROP.DONE_FOLDER_ID);
  if (doneId) {
    try {
      done = DriveApp.getFolderById(doneId);
      if (done.isTrashed()) done = null;
    } catch (e) {
      done = null;
    }
  }
  if (!done) {
    done = queue.createFolder(CONFIG.DONE_FOLDER_NAME);
    props.setProperty(PROP.DONE_FOLDER_ID, done.getId());
  }
  return { queue: queue, done: done, created: created };
}

function installTriggers_() {
  removeTriggers_();
  ScriptApp.newTrigger('autoRun').timeBased().everyMinutes(CONFIG.CHECK_EVERY_MINUTES).create();
  ScriptApp.newTrigger('dailyMaintenance').timeBased().everyDays(1).atHour(4).create();
}

function removeTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    const fn = t.getHandlerFunction();
    if (fn === 'autoRun' || fn === 'dailyMaintenance') ScriptApp.deleteTrigger(t);
  });
}

function selectedListRows_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getActiveSheet();
  if (sheet.getName() !== CONFIG.LIST_SHEET) return [];
  const range = sheet.getActiveRange();
  if (!range) return [];
  const rows = [];
  for (let r = range.getRow(); r < range.getRow() + range.getNumRows(); r++) {
    if (r >= 2 && r <= sheet.getLastRow()) rows.push(r);
  }
  return rows;
}

function setRow_(ctx, entry, status, note, linkUrl) {
  if (entry.statusText === status && entry.noteText === note && !linkUrl) return;
  if (linkUrl) {
    ctx.sheet.getRange(entry.row, COL.STATUS).setValue(status);
    ctx.sheet
      .getRange(entry.row, COL.NOTE)
      .setRichTextValue(SpreadsheetApp.newRichTextValue().setText(note).setLinkUrl(linkUrl).build());
  } else {
    ctx.sheet.getRange(entry.row, COL.STATUS, 1, 2).setValues([[status, note]]);
  }
  entry.statusText = status;
  entry.noteText = note;
}

// =====================================================================
//  状態の保存（どの動画をどこまで処理したか）
// =====================================================================

function loadState_(props, fileId) {
  const raw = props.getProperty(PROP.STATE_PREFIX + fileId);
  if (!raw) return {};
  try {
    return JSON.parse(raw) || {};
  } catch (e) {
    return {};
  }
}

function saveState_(props, fileId, state) {
  props.setProperty(PROP.STATE_PREFIX + fileId, JSON.stringify(state));
}

function clearState_(props, fileId) {
  props.deleteProperty(PROP.STATE_PREFIX + fileId);
}

function backupSharing_(file, state) {
  if (state.sharingBackup) return;
  state.sharingBackup = { access: String(file.getSharingAccess()), permission: String(file.getSharingPermission()) };
}

function restoreSharing_(file, state) {
  if (!state.sharingBackup) return;
  try {
    file.setSharing(DriveApp.Access[state.sharingBackup.access], DriveApp.Permission[state.sharingBackup.permission]);
    delete state.sharingBackup;
  } catch (e) {
    // 共有設定を戻せなくても投稿処理は続ける
  }
}

// =====================================================================
//  メール通知
// =====================================================================

function sendCycleMail_(ctx) {
  const mode = String(ctx.settings[SETTING.MAIL] || '投稿とエラー');
  if (mode.indexOf('送らない') !== -1) return;
  const lines = [];
  if (ctx.posted.length && mode.indexOf('エラーのみ') === -1) {
    lines.push('✅ Instagram に投稿しました');
    ctx.posted.forEach(function (p) {
      lines.push('・' + p.name + (p.permalink ? '\n  ' + p.permalink : ''));
    });
    lines.push('');
  }
  if (ctx.failed.length) {
    lines.push('❌ 投稿できなかった動画があります');
    ctx.failed.forEach(function (f) {
      lines.push('・' + f.name + '\n  理由: ' + f.reason);
    });
    lines.push('', '原因を直したら、スプレッドシートで行を選んでメニュー「選んだ行をやり直す」を押してください。', '');
  }
  if (!lines.length) return;
  lines.push('スプレッドシート: ' + ctx.ss.getUrl());
  const subject = ctx.failed.length ? '【Instagram自動投稿】投稿できなかった動画があります' : '【Instagram自動投稿】投稿しました';
  sendMail_(subject, lines.join('\n'));
}

function notifyAuthProblem_(props, e) {
  const last = Number(props.getProperty(PROP.AUTH_ALERT_AT) || 0);
  if (Date.now() - last < 86400000) return; // 同じお知らせは1日1回まで
  props.setProperty(PROP.AUTH_ALERT_AT, String(Date.now()));
  sendMail_(
    '【Instagram自動投稿】Instagram に接続できません',
    'Instagram に接続できなかったため、自動投稿を進められません。\n\n理由: ' + explainError_(e) + '\n\n' +
      'トークンの期限切れの可能性があります。新しいトークンを取得して、スプレッドシートのメニュー「② Instagramのトークンを登録」から登録し直してください。'
  );
}

function sendMail_(subject, body) {
  try {
    const to = Session.getEffectiveUser().getEmail();
    if (to) MailApp.sendEmail(to, subject, body);
  } catch (e) {
    // メールが送れなくても処理は続ける
  }
}

// =====================================================================
//  小さな道具
// =====================================================================

function now_() {
  return new Date(Date.now());
}

function timeLeft_(ctx) {
  return CONFIG.TIME_BUDGET_MS - (Date.now() - ctx.startedMs);
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return null;
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

// =====================================================================
//  URL からの取り込み（取り込み予定シート）
// =====================================================================

/**
 * フォルダに置かれた JSON（[{url, file, caption, date, type}, ...]）を「取り込み予定」シートに読み込む。
 * 読み込んだ JSON は「投稿済み」フォルダへ移す。
 */
function loadImportFiles_(ctx) {
  const it = ctx.folders.queue.getFiles();
  const jsons = [];
  while (it.hasNext()) {
    const f = it.next();
    if (f.isTrashed()) continue;
    if (/\.json$/i.test(f.getName()) || String(f.getMimeType()) === 'application/json') jsons.push(f);
  }
  jsons.forEach(function (f) {
    let list;
    try {
      list = JSON.parse(f.getBlob().getDataAsString('UTF-8'));
      if (!Array.isArray(list)) throw new Error('配列ではありません');
    } catch (e) {
      ctx.messages.push('「' + f.getName() + '」を読み込めませんでした（' + (e && e.message) + '）。');
      f.setName('読み込めません_' + f.getName());
      f.moveTo(ctx.folders.done);
      return;
    }
    const rows = list
      .filter(function (x) {
        return x && (x.url || x.video_url);
      })
      .map(function (x) {
        return [
          String(x.url || x.video_url),
          String(x.file || x.name || ''),
          String(x.caption == null ? '' : x.caption),
          String(x.date || x.publish_at || ''),
          String(x.type || ''),
          '',
        ];
      });
    if (rows.length) {
      const sheet = ensureImportSheet_(ctx.ss);
      const start = sheet.getLastRow() + 1;
      sheet.getRange(start, 1, rows.length, IMPORT_HEADERS.length).setNumberFormat('@');
      sheet.getRange(start, 1, rows.length, IMPORT_HEADERS.length).setValues(rows);
    }
    ctx.messages.push('「' + f.getName() + '」から ' + rows.length + ' 本を「' + CONFIG.IMPORT_SHEET + '」シートに追加しました。');
    f.setName('読み込み済み_' + f.getName());
    f.moveTo(ctx.folders.done);
  });
}

function ensureImportSheet_(ss) {
  let sheet = ss.getSheetByName(CONFIG.IMPORT_SHEET);
  if (sheet) return sheet;
  sheet = ss.insertSheet(CONFIG.IMPORT_SHEET);
  sheet.getRange(1, 1, 1, IMPORT_HEADERS.length).setValues([IMPORT_HEADERS]).setFontWeight('bold').setBackground('#e0f2fe');
  sheet.setFrozenRows(1);
  sheet.setColumnWidth(ICOL.URL, 160);
  sheet.setColumnWidth(ICOL.NAME, 200);
  sheet.setColumnWidth(ICOL.CAPTION, 360);
  sheet.setColumnWidth(ICOL.DATE, 140);
  sheet.setColumnWidth(ICOL.TYPE, 120);
  sheet.setColumnWidth(ICOL.STATUS, 240);
  return sheet;
}

/** 投稿日時が近づいた（または日時が空欄の）行の動画を URL から取り込み、投稿リストに載せる */
function importDueVideos_(ctx) {
  const sheet = ctx.ss.getSheetByName(CONFIG.IMPORT_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return;
  const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, IMPORT_HEADERS.length).getValues();
  const now = ctx.now.getTime();
  const horizon = now + CONFIG.IMPORT_AHEAD_HOURS * 3600000;
  const due = [];
  values.forEach(function (v, i) {
    const row = i + 2;
    const url = String(v[ICOL.URL - 1] || '').trim();
    const status = String(v[ICOL.STATUS - 1] || '');
    if (!url || status.indexOf(IMPORT_DONE) === 0) return;
    const rawDate = v[ICOL.DATE - 1];
    let at = null;
    if (rawDate !== '' && rawDate != null) {
      at = parseDateCell_(rawDate, ctx.tz);
      if (!at) {
        sheet.getRange(row, ICOL.STATUS).setValue('✏ 投稿日時が読み取れません（例: 2026/12/10 19:00）');
        return;
      }
    }
    if (at && at.getTime() > horizon) return;
    due.push({ row: row, url: url, name: String(v[ICOL.NAME - 1] || '').trim(), caption: v[ICOL.CAPTION - 1], rawDate: rawDate, at: at, type: String(v[ICOL.TYPE - 1] || '').trim() });
  });
  due.sort(function (a, b) {
    return (a.at ? a.at.getTime() : 0) - (b.at ? b.at.getTime() : 0);
  });

  let count = 0;
  for (let i = 0; i < due.length && count < CONFIG.IMPORT_PER_RUN; i++) {
    if (timeLeft_(ctx) < 150 * 1000) break;
    const d = due[i];
    try {
      const res = UrlFetchApp.fetch(d.url, { muteHttpExceptions: true, followRedirects: true });
      const code = res.getResponseCode();
      if (code === 404) {
        sheet.getRange(d.row, ICOL.STATUS).setValue('⏳ 動画がまだ見つかりません（10分ごとに確認します）');
        continue;
      }
      if (code >= 400) {
        sheet.getRange(d.row, ICOL.STATUS).setValue('⚠ 取り込めません（HTTP ' + code + '）。あとでもう一度試します');
        continue;
      }
      const blob = res.getBlob();
      const name = d.name || decodeURIComponent(d.url.split('?')[0].split('/').pop() || 'video.mp4');
      blob.setName(name);
      if (/\.mp4$/i.test(name)) blob.setContentType('video/mp4');
      else if (/\.mov$/i.test(name)) blob.setContentType('video/quicktime');
      const file = ctx.folders.queue.createFile(blob);
      const type = TYPE_OPTIONS.indexOf(d.type) !== -1 ? d.type : ctx.defaultType;
      const listRow = ctx.sheet.getLastRow() + 1;
      ctx.sheet.getRange(listRow, COL.CAPTION).setNumberFormat('@');
      ctx.sheet
        .getRange(listRow, 1, 1, NUM_COLS)
        .setValues([['', d.caption == null ? '' : String(d.caption), d.rawDate == null ? '' : d.rawDate, type, STATUS.PENDING, '', file.getId()]]);
      ctx.sheet.getRange(listRow, COL.VIDEO).setFormula(videoLinkFormula_(file));
      const state = loadState_(ctx.props, file.getId());
      state.addedAt = Date.now();
      saveState_(ctx.props, file.getId(), state);
      sheet.getRange(d.row, ICOL.STATUS).setValue(IMPORT_DONE + '（' + Utilities.formatDate(ctx.now, ctx.tz, 'M/d HH:mm') + '）');
      count++;
    } catch (e) {
      sheet.getRange(d.row, ICOL.STATUS).setValue('⚠ 取り込めません: ' + String((e && e.message) || e).slice(0, 200) + '（あとでもう一度試します）');
    }
  }
}

function isVideoFile_(file) {
  const mime = String(file.getMimeType() || '');
  return mime.indexOf('video/') === 0 || /\.(mp4|mov|m4v)$/i.test(file.getName());
}

function videoLinkFormula_(file) {
  const name = String(file.getName()).replace(/"/g, '""');
  return '=HYPERLINK("https://drive.google.com/file/d/' + file.getId() + '/view","' + name + '")';
}

function buildCaption_(caption, footer) {
  if (!footer) return caption;
  if (!caption) return footer;
  if (caption.indexOf(footer) !== -1) return caption;
  return caption + '\n\n' + footer;
}

function captionProblems_(caption) {
  const problems = [];
  if (caption.length > CONFIG.CAPTION_MAX_CHARS) {
    problems.push('キャプションが長すぎます（' + caption.length + '文字 / ' + CONFIG.CAPTION_MAX_CHARS + '文字まで）');
  }
  const tags = caption.match(/#[^\s#@]+/g) || [];
  if (tags.length > CONFIG.CAPTION_MAX_HASHTAGS) {
    problems.push('ハッシュタグが多すぎます（' + tags.length + '個 / ' + CONFIG.CAPTION_MAX_HASHTAGS + '個まで）');
  }
  return problems;
}

/** シートの「投稿日時」セルを Date にする。読めなければ null。 */
function parseDateCell_(value, tz) {
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
  const text = String(value)
    .replace(/[０-９：／]/g, function (c) {
      return { '：': ':', '／': '/' }[c] || String.fromCharCode(c.charCodeAt(0) - 0xfee0);
    })
    .trim();
  const m = text.match(/^(\d{4})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})日?(?:\s+(\d{1,2})[:時](\d{2})?分?)?$/);
  if (!m) return null;
  const base = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  if (isNaN(base.getTime())) return null;
  const offset = Utilities.formatDate(base, tz, 'XXX');
  const iso = m[1] + '-' + pad2_(m[2]) + '-' + pad2_(m[3]) + 'T' + pad2_(m[4] || 0) + ':' + pad2_(m[5] || 0) + ':00' + (offset === 'Z' ? '+00:00' : offset);
  const d = new Date(iso);
  return isNaN(d.getTime()) ? null : d;
}

function pad2_(n) {
  return ('0' + Number(n)).slice(-2);
}

function formatDateJa_(date, tz) {
  const days = ['', '月', '火', '水', '木', '金', '土', '日'];
  return Utilities.formatDate(date, tz, 'M/d') + '(' + days[Number(Utilities.formatDate(date, tz, 'u'))] + ') ' + Utilities.formatDate(date, tz, 'HH:mm');
}

function formatTimeJa_(date, tz) {
  return Utilities.formatDate(date, tz, 'HH:mm');
}

function explainError_(e) {
  const msg = e && e.message ? String(e.message) : String(e);
  if (e && e.code === 190) return 'トークンが無効か、期限切れです。新しいトークンを登録してください。（' + msg + '）';
  if (isAuthError_(e)) return '投稿の権限がありません。トークンを作るときに投稿の権限を許可したか確認してください。（' + msg + '）';
  if (e && e.isContainerError) return msg + '。動画の形式（MP4・3秒〜15分・縦長がおすすめ）を確認してください。';
  return msg;
}

function summarizeCycle_(ctx) {
  const lines = [];
  lines.push('投稿した動画: ' + ctx.posted.length + ' 件');
  if (ctx.failed.length) lines.push('止まった動画: ' + ctx.failed.length + ' 件（「投稿リスト」の理由を確認してください）');
  ctx.messages.forEach(function (m) {
    lines.push('・' + m);
  });
  lines.push('', '予定は「投稿リスト」の「予定・結果」欄で確認できます。');
  return lines.join('\n');
}
