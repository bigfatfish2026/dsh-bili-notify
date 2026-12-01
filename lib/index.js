/**
 * dsh-bili-notify: read the parts of bilibili that the video plugin cannot see —
 * @ mentions, replies, and the comment section under a video — and (only when
 * asked) post a comment back.
 *
 * Anonymous by default: public video comments work without a cookie. Everything
 * account-scoped needs SESSDATA + bili_jct, read from the environment variable
 * named by `cookieEnv` (or `cookie` in config).
 */
import z from '@deepseek-ai/schemastery';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BiliNotifyClient, DEFAULT_USER_AGENT, parseCookieHeader } from './api.js';
import {
  applyCommentsTool,
  applyFeedTools,
  applyReplyTool,
  applyUnreadTool,
} from './tools.js';

/** Cordis plugin name used by loader diagnostics. */
export const name = 'dsh-bili-notify';

/** Services required before the plugin starts. */
export const inject = ['tools', 'systemPrompt'];

/** Environment variable naming the bilibili session cookie. */
export const DEFAULT_COOKIE_ENV = 'BILIBILI_SESSDATA';

/** Default cooperative tool-call budget (ms). */
export const DEFAULT_TOOL_TIMEOUT_MS = 30_000;

/** Worst-case rows a single feed call may return. */
export const MAX_FEED_ROWS = 50;

export const Config = z.object({
  cookie: z.string().role('secret'),
  cookieEnv: z.string().default(DEFAULT_COOKIE_ENV),
  /** 凭据文件（KEY=VALUE）；默认 ~/.dsh/credentials/bili-notify.env */
  cookieFile: z.string().default(path.join(os.homedir(), '.dsh', 'credentials', 'bili-notify.env')),
  userAgent: z.string(),
  requestTimeoutMs: z.number().min(1).default(DEFAULT_TOOL_TIMEOUT_MS),
  timeoutMs: z.number().step(1).min(1).default(DEFAULT_TOOL_TIMEOUT_MS),
  maxFeedRows: z.number().step(1).min(1).default(MAX_FEED_ROWS),
});

/** @param {unknown} value @returns {string | undefined} */
/** 从凭据文件里按 KEY=VALUE 取 cookie；取不到返回 undefined。 */
function readCookieFile(file, key) {
  if (!file) return undefined;
  try {
    const txt = fs.readFileSync(file, 'utf8');
    const m = new RegExp('^\\s*' + key + '\\s*=\\s*(.+)$', 'm').exec(txt);
    return m ? m[1].trim().replace(/^["']|["']$/g, '') : undefined;
  } catch {
    return undefined;
  }
}

function configured(value) {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Accept a full Cookie header or the bare SESSDATA token people tend to paste
 * into `.env`, and return '' when the input carries no SESSDATA at all.
 *
 * The empty-string case matters: a Firefox jar that still holds buvid3/bili_jct
 * after the browser logged out parses as name=value cookies but has no
 * SESSDATA. Prefixing it (`SESSDATA=buvid3=...`) used to fake a login, so
 * `authenticated` said true and the account tools failed with -101 instead of
 * degrading to the anonymous mode. Returning '' keeps anonymous honest.
 * @param {string} raw
 */
export function normalizeCookie(raw) {
  const text = raw.trim();
  if (text.length === 0) return '';
  const jars = parseCookieHeader(text);
  if (jars.has('SESSDATA')) return text;
  // An `.env` line pasted as-is carries the token under the env-var name;
  // rename that pair instead of nesting it under a fake SESSDATA.
  if (jars.has(DEFAULT_COOKIE_ENV)) {
    const rest = text
      .split(';')
      .slice(1)
      .map((part) => part.trim())
      .filter(Boolean);
    return [`SESSDATA=${jars.get(DEFAULT_COOKIE_ENV)}`, ...rest].join('; ');
  }
  // No `=` anywhere: a bare token. Otherwise this is a cookie header without
  // SESSDATA (logged-out jar) — say so instead of inventing one.
  if (text.includes('=')) return '';
  return `SESSDATA=${text}`;
}

/** Where the desktop Firefox snap keeps its cookie jar. */
export const FIREFOX_COOKIES = path.join(
  os.homedir(),
  'snap',
  'firefox',
  'common',
  '.mozilla',
  'firefox',
  'apzsvlo9.default',
  'cookies.sqlite',
);

/**
 * Pull the live `.bilibili.com` cookies out of the Firefox profile. This is the
 * freshest source available: SESSDATA gets rotated as she browses, while a
 * `.env` copy goes stale within days.
 * @param {string} [dbPath]
 * @returns {string} a Cookie header value, or '' when unreadable
 */
export function readFirefoxCookie(dbPath = FIREFOX_COOKIES) {
  const tmp = path.join(os.tmpdir(), `dsh-bili-notify-${process.pid}.sqlite`);
  try {
    fs.copyFileSync(dbPath, tmp);
    const db = new DatabaseSync(tmp, { readOnly: true });
    try {
      const rows = db
        .prepare("select name, value from moz_cookies where host like '%bilibili.com'")
        .all();
      return rows.map((row) => `${row.name}=${row.value}`).join('; ');
    } finally {
      db.close();
    }
  } catch {
    return '';
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  }
}

const GUIDANCE =
  'bili_notify_unread / bili_mentions / bili_replies read the bilibili account\'s notifications (mentioned-in and replied-to), ' +
  'and bili_comments reads a video\'s comment section by bvid. They need SESSDATA for account-scoped reads; public comments work anonymously. ' +
  'bili_comment_reply posts a comment to the logged-in account — call it only when the human explicitly asked to reply.';

/**
 * Register the client, the system-prompt guidance and the five tools.
 * @param {any} ctx cordis context
 * @param {any} config schemastery-defaulted plugin config
 */
export function apply(ctx, config) {
  const literalCookie = configured(config.cookie);
  const cookieEnvName = configured(config.cookieEnv) ?? DEFAULT_COOKIE_ENV;
  const envCookie = configured(process.env[cookieEnvName]);
  const fileCookie = configured(readCookieFile(config.cookieFile, cookieEnvName));

  // Explicit config wins so a temporary account switch actually takes effect;
  // the Firefox jar is the fallback (README teaches env/file first). It is the
  // freshest source when nobody configured anything, hence last instead of first.
  const firefoxCookie = configured(readFirefoxCookie());
  const raw = literalCookie ?? envCookie ?? fileCookie ?? firefoxCookie;
  const cookie = raw === undefined ? '' : normalizeCookie(raw);

  const client = new BiliNotifyClient({
    ...(cookie ? { cookie } : {}),
    userAgent: configured(config.userAgent) ?? DEFAULT_USER_AGENT,
    requestTimeoutMs: config.requestTimeoutMs,
  });

  if (!client.authenticated) {
    // Anonymous is a supported mode, but say so once — silence reads as "broken".
    ctx.logger?.('bili-notify')?.info?.(
      `没有找到可用的 SESSDATA（配置/cookie 变量 ${cookieEnvName}/凭据文件/Firefox cookie 库都没有），只启用公开视频评论`,
    );
  }

  ctx.systemPrompt.section({
    name: 'tool:bili-notify',
    order: 112,
    text: GUIDANCE,
  });

  const maxFeedRows = config.maxFeedRows;
  ctx.tools.register(applyUnreadTool(client, config.timeoutMs));
  for (const tool of applyFeedTools(client, config.timeoutMs, maxFeedRows)) {
    ctx.tools.register(tool);
  }
  ctx.tools.register(applyCommentsTool(client, config.timeoutMs));
  ctx.tools.register(applyReplyTool(client, config.timeoutMs));
}
