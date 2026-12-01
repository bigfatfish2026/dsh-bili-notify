/**
 * normalizeCookie 与 authenticated 的判定。
 *
 * 要锁住的四件事：
 *
 *   1. 完整 Cookie 头原样返回，authenticated 为真。
 *   2. 裸 SESSDATA 令牌补成 `SESSDATA=<token>`。
 *   3. Firefox 库退出登录后只剩 buvid3/bili_jct（没有 SESSDATA）时返回空串，
 *      authenticated 为假——修前这里会拼出 `SESSDATA=buvid3=...` 假登录。
 *   4. 空输入仍是空串，不闪出一个空 SESSDATA。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { BiliNotifyClient } from '../lib/api.js';
import { normalizeCookie } from '../lib/index.js';

/** @param {string} cookie */
function clientOf(cookie) {
  return new BiliNotifyClient({ cookie });
}

test('完整 Cookie 头原样返回，authenticated 为真', () => {
  const header = 'SESSDATA=abc123; bili_jct=csrf456; buvid3=xyz';
  assert.equal(normalizeCookie(header), header);
  const client = clientOf(normalizeCookie(header));
  assert.equal(client.authenticated, true);
  assert.equal(client.csrf, 'csrf456');
});

test('裸令牌补成 SESSDATA=<token>', () => {
  assert.equal(normalizeCookie('abc123'), 'SESSDATA=abc123');
  assert.equal(clientOf(normalizeCookie('abc123')).authenticated, true);
});

test('只有 buvid3/bili_jct 的 cookie 不拼假 SESSDATA，authenticated 为假', () => {
  // 浏览器退出登录后 Firefox 库里的真实形态：有别的 bilibili cookie，没 SESSDATA。
  const loggedOut = 'buvid3=A1B2C3; bili_jct=deadbeef; buvid4=zzz';
  assert.equal(normalizeCookie(loggedOut), '');
  assert.equal(clientOf(normalizeCookie(loggedOut)).authenticated, false);
});

test('.env 行整行贴进来时按 SESSDATA 重命名，不嵌套', () => {
  assert.equal(
    normalizeCookie('BILIBILI_SESSDATA=tok789; bili_jct=csrf456'),
    'SESSDATA=tok789; bili_jct=csrf456',
  );
});

test('空输入保持空串', () => {
  assert.equal(normalizeCookie(''), '');
  assert.equal(normalizeCookie('   '), '');
  assert.equal(clientOf(normalizeCookie('')).authenticated, false);
});
