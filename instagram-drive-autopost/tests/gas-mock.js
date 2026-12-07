'use strict';
/**
 * Google Apps Script の各サービスと Instagram API を、テスト用に Node 上でまねるモック。
 * Code.gs を vm コンテキストで読み込み、本物に近い流れで動作を確認する。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const CODE_PATH = path.join(__dirname, '..', 'Code.gs');
const TZ = 'Asia/Tokyo';

// --------------------------------------------------------------------- Utilities

function formatDate(date, tz, fmt) {
  const parts = {};
  new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  })
    .formatToParts(date)
    .forEach((p) => (parts[p.type] = p.value));
  const offsetName = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' })
    .formatToParts(date)
    .find((p) => p.type === 'timeZoneName').value;
  const offset = offsetName === 'GMT' ? 'Z' : offsetName.replace('GMT', '');
  const weekday = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[parts.weekday];
  return fmt.replace(/yyyy|MM|M|dd|d|HH|mm|ss|u|XXX/g, (t) => {
    switch (t) {
      case 'yyyy': return parts.year;
      case 'MM': return parts.month;
      case 'M': return String(Number(parts.month));
      case 'dd': return parts.day;
      case 'd': return String(Number(parts.day));
      case 'HH': return parts.hour;
      case 'mm': return parts.minute;
      case 'ss': return parts.second;
      case 'u': return String(weekday);
      case 'XXX': return offset;
    }
    return t;
  });
}

// --------------------------------------------------------------------- 汎用: 未実装メソッドは自分自身を返す

function makeChainable(target) {
  let proxy;
  proxy = new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return obj[prop];
      if (typeof prop === 'symbol') return undefined;
      return () => proxy;
    },
  });
  return proxy;
}

// --------------------------------------------------------------------- Spreadsheet

class FakeSheet {
  constructor(name) {
    this.name = name;
    this.cells = {}; // "r,c" -> value
    this.links = {}; // "r,c" -> url
    this.formulas = {};
    this.activeRange = null;
    this.hidden = [];
  }
  getName() { return this.name; }
  setName(n) { this.name = n; return this; }
  getLastRow() {
    let last = 0;
    for (const key of Object.keys(this.cells)) {
      const [r] = key.split(',').map(Number);
      if (this.cells[key] !== '' && this.cells[key] != null && r > last) last = r;
    }
    return last;
  }
  get(r, c) { const v = this.cells[r + ',' + c]; return v == null ? '' : v; }
  set(r, c, v) { this.cells[r + ',' + c] = v; delete this.links[r + ',' + c]; }
  getRange(a, b, c, d) {
    if (typeof a === 'string') {
      const m = a.match(/^([A-Z])(\d+):([A-Z])(\d*)$/);
      const col = m[1].charCodeAt(0) - 64;
      return new FakeRange(this, Number(m[2]), col, 1000, 1).proxy;
    }
    return new FakeRange(this, a, b, c || 1, d || 1).proxy;
  }
  getActiveRange() { return this.activeRange; }
  setActiveRows(row, numRows) {
    this.activeRange = { getRow: () => row, getNumRows: () => numRows };
  }
  hideColumns(c) { this.hidden.push(c); }
  // 表示用のヘルパー
  row(r) {
    const out = [];
    for (let c = 1; c <= 7; c++) out.push(this.get(r, c));
    return out;
  }
}
['setFrozenRows', 'setColumnWidth'].forEach((m) => (FakeSheet.prototype[m] = function () { return this; }));

class FakeRange {
  constructor(sheet, row, col, numRows, numCols) {
    Object.assign(this, { sheet, row, col, numRows, numCols });
    this.proxy = makeChainable(this);
  }
  getRow() { return this.row; }
  getNumRows() { return this.numRows; }
  getValue() { return this.sheet.get(this.row, this.col); }
  getValues() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const line = [];
      for (let c = 0; c < this.numCols; c++) line.push(this.sheet.get(this.row + r, this.col + c));
      out.push(line);
    }
    return out;
  }
  setValue(v) { this.sheet.set(this.row, this.col, v); return this.proxy; }
  setValues(rows) {
    if (rows.length !== this.numRows || rows[0].length !== this.numCols) {
      throw new Error(`setValues size mismatch: ${rows.length}x${rows[0].length} vs ${this.numRows}x${this.numCols}`);
    }
    rows.forEach((line, r) => line.forEach((v, c) => this.sheet.set(this.row + r, this.col + c, v)));
    return this.proxy;
  }
  setFormula(f) {
    const m = f.match(/^=HYPERLINK\("([^"]*)","((?:[^"]|"")*)"\)$/);
    this.sheet.set(this.row, this.col, m ? m[2].replace(/""/g, '"') : f);
    this.sheet.formulas[this.row + ',' + this.col] = f;
    if (m) this.sheet.links[this.row + ',' + this.col] = m[1];
    return this.proxy;
  }
  setRichTextValue(rt) {
    this.sheet.set(this.row, this.col, rt.text);
    if (rt.url) this.sheet.links[this.row + ',' + this.col] = rt.url;
    return this.proxy;
  }
}

class FakeSpreadsheet {
  constructor() {
    this.sheets = [new FakeSheet('シート1')];
    this.active = this.sheets[0];
  }
  getSheetByName(n) { return this.sheets.find((s) => s.name === n) || null; }
  getSheets() { return this.sheets.slice(); }
  insertSheet(name, index) {
    const s = new FakeSheet(name);
    if (index === 0) this.sheets.unshift(s);
    else this.sheets.push(s);
    return s;
  }
  getSpreadsheetTimeZone() { return TZ; }
  getUrl() { return 'https://docs.google.com/spreadsheets/d/SHEET/edit'; }
  getActiveSheet() { return this.active; }
}

class FakeUi {
  constructor() {
    this.alerts = [];
    this.prompts = [];
    this.confirm = 'YES';
    this.ButtonSet = { OK: 'OK', OK_CANCEL: 'OK_CANCEL', YES_NO: 'YES_NO' };
    this.Button = { OK: 'OK', CANCEL: 'CANCEL', YES: 'YES', NO: 'NO' };
  }
  alert(title, body, buttons) {
    this.alerts.push({ title, body: body || '' });
    return buttons === 'YES_NO' ? this.confirm : 'OK';
  }
  prompt() {
    const text = this.prompts.shift();
    return { getSelectedButton: () => (text == null ? 'CANCEL' : 'OK'), getResponseText: () => text };
  }
  createMenu() { return makeChainable({}); }
  lastAlert() { return this.alerts[this.alerts.length - 1]; }
}

// --------------------------------------------------------------------- Drive

let idCounter = 0;
const newId = (p) => p + ++idCounter;

class FakeFolder {
  constructor(drive, name, parent) {
    Object.assign(this, { drive, name, parent, id: newId('folder'), trashed: false });
    drive.folders[this.id] = this;
  }
  getId() { return this.id; }
  getName() { return this.name; }
  getUrl() { return 'https://drive.google.com/drive/folders/' + this.id; }
  isTrashed() { return this.trashed; }
  createFolder(name) { return new FakeFolder(this.drive, name, this); }
  createFile(blob) {
    return new FakeFile(this.drive, this, blob.name, { size: blob.size, mime: blob.contentType, text: blob.text });
  }
  files() { return Object.values(this.drive.files).filter((f) => f.parent === this); }
  getFiles() {
    const list = this.files();
    let i = 0;
    return { hasNext: () => i < list.length, next: () => list[i++] };
  }
}

class FakeFile {
  constructor(drive, folder, name, opts = {}) {
    Object.assign(this, {
      drive,
      parent: folder,
      name,
      id: newId('file'),
      size: opts.size || 5 * 1024 * 1024,
      mime: opts.mime || 'video/mp4',
      created: opts.created || drive.clock.now,
      trashed: false,
      access: 'PRIVATE',
      permission: 'NONE',
      sharingLocked: !!opts.sharingLocked,
      text: opts.text,
    });
    drive.files[this.id] = this;
  }
  getId() { return this.id; }
  getName() { return this.name; }
  getSize() { return this.size; }
  getMimeType() { return this.mime; }
  getDateCreated() { return { getTime: () => this.created }; }
  isTrashed() { return this.trashed; }
  getBlob() {
    const text = this.text;
    return { fakeBlobOf: this.id, size: this.size, getDataAsString: () => text };
  }
  setName(n) { this.name = n; return this; }
  moveTo(folder) { this.parent = folder; return this; }
  getSharingAccess() { return { toString: () => this.access }; }
  getSharingPermission() { return { toString: () => this.permission }; }
  setSharing(access, permission) {
    if (this.sharingLocked && access === 'ANYONE_WITH_LINK') throw new Error('共有設定を変更する権限がありません');
    this.access = String(access);
    this.permission = String(permission);
  }
}

class FakeDrive {
  constructor(clock) {
    this.clock = clock;
    this.folders = {};
    this.files = {};
    this.Access = { PRIVATE: 'PRIVATE', ANYONE_WITH_LINK: 'ANYONE_WITH_LINK', ANYONE: 'ANYONE', DOMAIN: 'DOMAIN' };
    this.Permission = { NONE: 'NONE', VIEW: 'VIEW', EDIT: 'EDIT', COMMENT: 'COMMENT' };
  }
  createFolder(name) { return new FakeFolder(this, name, null); }
  getFolderById(id) {
    if (!this.folders[id]) throw new Error('No item with the given ID could be found');
    return this.folders[id];
  }
  getFileById(id) {
    if (!this.files[id]) throw new Error('No item with the given ID could be found');
    return this.files[id];
  }
  folderNamed(name) { return Object.values(this.folders).find((f) => f.name === name); }
  addVideo(name, opts) {
    return new FakeFile(this, this.folderNamed('Instagram自動投稿'), name, opts);
  }
  addJson(name, data) {
    const text = typeof data === 'string' ? data : JSON.stringify(data);
    return new FakeFile(this, this.folderNamed('Instagram自動投稿'), name, { mime: 'application/json', text, size: text.length });
  }
}

// --------------------------------------------------------------------- Instagram API

class FakeInstagram {
  constructor(drive, opts = {}) {
    Object.assign(
      this,
      {
        token: 'IGAAtesttoken',
        userId: '17841400000000001',
        username: 'tutor_official',
        resumableSupported: true,
        linkFetchWorks: true,
        processingPolls: 1,
        finalStatus: 'FINISHED',
        quotaUsage: 0,
        failNextPublish: null,
        // graph.facebook.com 用: Facebook ページ経由で見つかるか / me で分かるか（統合ログイン）/ debug_token の期限
        fbPages: true,
        unifiedMe: false,
        debugExpiresAt: undefined,
      },
      opts
    );
    this.drive = drive;
    this.calls = [];
    this.containers = {};
    this.published = [];
    this.seq = 5000;
    this.queuedErrors = {};
    this.remoteFiles = {};
  }
  json(status, body) {
    return { getResponseCode: () => status, getContentText: () => JSON.stringify(body) };
  }
  err(status, message, code, extra) {
    return this.json(status, { error: Object.assign({ message, type: 'OAuthException', code }, extra || {}) });
  }
  fetch(url, opts = {}) {
    const u = new URL(url);
    const method = (opts.method || 'get').toUpperCase();
    const params = method === 'GET' ? Object.fromEntries(u.searchParams) : Object.assign({}, opts.payload);
    const call = { method, host: u.host, path: u.pathname, params, headers: opts.headers || {}, payload: opts.payload };
    this.calls.push(call);
    if (this.queuedErrors[u.pathname] && this.queuedErrors[u.pathname].length) {
      const [status, body] = this.queuedErrors[u.pathname].shift();
      return this.json(status, body);
    }

    if (u.host === 'raw.githubusercontent.com') {
      const remote = this.remoteFiles && this.remoteFiles[url];
      if (!remote) return { getResponseCode: () => 404, getContentText: () => '404: Not Found' };
      const blob = {
        name: url.split('/').pop(),
        size: remote.size || 15 * 1024 * 1024,
        contentType: 'application/octet-stream',
        setName(n) { this.name = n; return this; },
        setContentType(t) { this.contentType = t; return this; },
        getName() { return this.name; },
      };
      return { getResponseCode: () => 200, getBlob: () => blob };
    }

    if (u.host === 'rupload.facebook.com') {
      if (call.headers.Authorization !== 'OAuth ' + this.token) return this.err(401, 'bad auth', 190);
      const cid = u.pathname.split('/').pop();
      const c = this.containers[cid];
      if (!c) return this.err(404, 'no container', 100);
      if (!opts.payload || opts.payload.size !== Number(call.headers.file_size)) return this.err(400, 'size mismatch', 100);
      c.uploaded = true;
      c.bytes = opts.payload.size;
      return this.json(200, { success: true, message: 'Upload successful.' });
    }

    if (params.access_token !== this.token) return this.err(400, 'Invalid OAuth access token.', 190);
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts[0] === 'refresh_access_token') {
      this.token = 'IGAArefreshed' + ++this.seq;
      return this.json(200, { access_token: this.token, token_type: 'bearer', expires_in: 5183944 });
    }
    parts.shift(); // バージョン
    const p = parts.join('/');

    if (p === 'me' && u.host === 'graph.instagram.com') {
      return this.json(200, { id: '999', user_id: this.userId, username: this.username, account_type: 'BUSINESS' });
    }
    if (p === 'me' && u.host === 'graph.facebook.com') {
      if (!this.unifiedMe) return this.err(400, '(#100) Tried accessing nonexisting field (user_id)', 100);
      return this.json(200, { id: 'sys1', user_id: this.userId, username: this.username });
    }
    if (p === 'debug_token' && u.host === 'graph.facebook.com') {
      if (this.debugExpiresAt === undefined) return this.err(400, 'not allowed', 100);
      return this.json(200, { data: { is_valid: true, expires_at: this.debugExpiresAt } });
    }
    if (p === this.userId && method === 'GET') {
      return this.json(200, { id: this.userId, username: this.username });
    }
    if (p === 'me/accounts' && u.host === 'graph.facebook.com') {
      if (!this.fbPages) return this.json(200, { data: [] });
      return this.json(200, {
        data: [
          { name: 'ページA', id: 'p1' },
          { name: '家庭教師ページ', id: 'p2', instagram_business_account: { id: this.userId, username: this.username } },
        ],
      });
    }
    if (p === this.userId + '/content_publishing_limit') {
      return this.json(200, { data: [{ config: { quota_total: 100, quota_duration: 86400 }, quota_usage: this.quotaUsage }] });
    }
    if (p === this.userId + '/media' && method === 'POST') {
      if (params.upload_type === 'resumable' && !this.resumableSupported) {
        return this.err(400, 'Invalid parameter', 100, { error_user_msg: 'upload_type is not supported' });
      }
      if (params.trial_params !== undefined) {
        let tp;
        try {
          tp = JSON.parse(params.trial_params);
        } catch (e) {
          return this.err(400, 'trial_params must be JSON', 100);
        }
        if (params.media_type !== 'REELS') return this.err(400, 'trial_params is only for REELS', 100);
        if (!['MANUAL', 'SS_PERFORMANCE'].includes(tp.graduation_strategy)) return this.err(400, 'Invalid graduation_strategy', 100);
      }
      const id = String(++this.seq);
      const c = { id, params, polls: 0, status: null, uploaded: !!params.video_url };
      this.containers[id] = c;
      const res = { id };
      if (params.upload_type === 'resumable') res.uri = 'https://rupload.facebook.com/ig-api-upload/v25.0/' + id;
      return this.json(200, res);
    }
    if (p === this.userId + '/media_publish' && method === 'POST') {
      if (this.failNextPublish) {
        const e = this.failNextPublish;
        this.failNextPublish = null;
        return this.err(e.status || 500, e.message || 'Server error', e.code || 2, e.extra);
      }
      const c = this.containers[params.creation_id];
      if (!c || c.status === 'PUBLISHED') return this.err(400, 'already published', 9004);
      if (c.status !== 'FINISHED') return this.err(400, 'not ready', 9007, { error_subcode: 2207027 });
      c.status = 'PUBLISHED';
      const mediaId = 'media' + c.id;
      this.published.push(Object.assign({ mediaId }, c.params));
      return this.json(200, { id: mediaId });
    }
    if (this.containers[p] && method === 'GET') {
      const c = this.containers[p];
      if (c.status === null) {
        if (!c.uploaded) return this.json(200, { id: p, status_code: 'IN_PROGRESS', status: 'waiting upload' });
        // video_url の場合は、このタイミングで Instagram が動画を取りに行く
        if (c.params.video_url && !c.fetched) {
          const fileId = new URL(c.params.video_url).searchParams.get('id');
          const f = this.drive.files[fileId];
          c.fetched = true;
          c.fetchOk = this.linkFetchWorks && f && f.access === 'ANYONE_WITH_LINK';
        }
        if (c.params.video_url && !c.fetchOk) {
          c.status = 'ERROR';
        } else if (c.polls < this.processingPolls) {
          c.polls++;
          return this.json(200, { id: p, status_code: 'IN_PROGRESS', status: 'processing' });
        } else {
          c.status = this.finalStatus;
        }
      }
      const detail = c.status === 'ERROR' ? 'Error: Media download has failed / format not supported' : c.status;
      return this.json(200, { id: p, status_code: c.status, status: detail });
    }
    if (p.startsWith('media') && method === 'GET') {
      return this.json(200, { id: p, permalink: 'https://www.instagram.com/reel/' + p + '/' });
    }
    return this.err(404, 'Unknown path ' + u.pathname, 100);
  }
}

// --------------------------------------------------------------------- 環境の組み立て

class FakeProps {
  constructor() { this.data = {}; }
  getProperty(k) { return Object.prototype.hasOwnProperty.call(this.data, k) ? this.data[k] : null; }
  setProperty(k, v) { this.data[k] = String(v); return this; }
  setProperties(obj) { Object.keys(obj).forEach((k) => this.setProperty(k, obj[k])); return this; }
  deleteProperty(k) { delete this.data[k]; return this; }
  getProperties() { return Object.assign({}, this.data); }
}

/**
 * @param {object} opts { now: '2026-12-08T10:00:00+09:00', ig: {...FakeInstagram options} }
 */
function createEnv(opts = {}) {
  const clock = { now: Date.parse(opts.now || '2026-12-08T10:00:00+09:00') };
  const drive = new FakeDrive(clock);
  const ig = new FakeInstagram(drive, opts.ig);
  const ss = new FakeSpreadsheet();
  const ui = new FakeUi();
  const props = new FakeProps();
  const triggers = [];
  const mails = [];

  const context = {
    console,
    __clock: clock,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      getUi: () => ui,
      newDataValidation: () => makeChainable({ build: () => ({}) }),
      newRichTextValue: () => {
        const rt = {};
        const b = {
          setText: (t) => ((rt.text = t), b),
          setLinkUrl: (...args) => ((rt.url = args[args.length - 1]), b),
          build: () => rt,
        };
        return b;
      },
    },
    DriveApp: drive,
    UrlFetchApp: { fetch: (url, o) => ig.fetch(url, o) },
    PropertiesService: { getScriptProperties: () => props },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ScriptApp: {
      getProjectTriggers: () => triggers.map((t) => ({ getHandlerFunction: () => t.fn, _t: t })),
      deleteTrigger: (t) => triggers.splice(triggers.indexOf(t._t), 1),
      newTrigger: (fn) => {
        const t = { fn };
        const b = makeChainable({ create: () => (triggers.push(t), t), everyMinutes: (n) => ((t.minutes = n), b), atHour: (h) => ((t.hour = h), b) });
        return b;
      },
    },
    MailApp: { sendEmail: (to, subject, body) => mails.push({ to, subject, body }) },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }), getScriptTimeZone: () => TZ },
    Utilities: {
      formatDate,
      sleep: (ms) => {
        clock.now += ms;
      },
    },
  };
  vm.createContext(context);
  vm.runInContext('Date.now = function () { return __clock.now; };', context);
  vm.runInContext(fs.readFileSync(CODE_PATH, 'utf8'), context, { filename: 'Code.gs' });

  const env = {
    context,
    clock,
    drive,
    ig,
    ss,
    ui,
    props,
    triggers,
    mails,
    /** コンテキスト内の関数を呼ぶ */
    call: (fn, ...args) => context[fn](...args),
    eval: (code) => vm.runInContext(code, context),
    setNow: (iso) => (clock.now = Date.parse(iso)),
    advanceMinutes: (m) => (clock.now += m * 60000),
    /** コンテキスト内の Date を作る（シートに日付を入れるとき用） */
    date: (iso) => vm.runInContext(`new Date(${JSON.stringify(iso)})`, context),
    list: () => ss.getSheetByName('投稿リスト'),
    settings: () => ss.getSheetByName('設定'),
    /** setup → トークン登録まで済ませる */
    ready() {
      env.call('setup');
      ui.prompts.push(ig.token);
      env.call('registerToken');
      return env;
    },
    rows() {
      const sheet = env.list();
      const out = [];
      for (let r = 2; r <= sheet.getLastRow(); r++) {
        const v = sheet.row(r);
        out.push({ row: r, name: v[0], caption: v[1], date: v[2], type: v[3], status: v[4], note: v[5], fileId: v[6], link: sheet.links[r + ',6'] });
      }
      return out;
    },
    state(fileId) {
      const raw = props.getProperty('st_' + fileId);
      return raw ? JSON.parse(raw) : {};
    },
    setCell(row, col, value) {
      env.list().set(row, col, value);
    },
    /** 「設定」シートの値を項目名で読み書きする */
    settingRow(label) {
      const sheet = env.settings();
      for (let r = 2; r <= sheet.getLastRow(); r++) if (sheet.get(r, 1) === label) return r;
      throw new Error('設定項目がありません: ' + label);
    },
    setting(label) {
      return env.settings().get(env.settingRow(label), 2);
    },
    setSetting(label, value) {
      env.settings().set(env.settingRow(label), 2, value);
    },
  };
  return env;
}

module.exports = { createEnv, formatDate };
