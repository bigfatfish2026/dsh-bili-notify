/**
 * bili_notify_unread 的登录态分支。
 *
 * 要证明的三件事：
 *
 *   1. 没有登录（client 抛「需要登录」，或 bilibili 回 -101）时不报错，返回
 *      loggedIn:false、四个计数归零，render 明确提示要先登录。
 *   2. 登录正常时 loggedIn:true，四个计数原样透传，render 与改前一字不差。
 *   3. 其它错误（超时之类）照旧抛出，不被登录分支吞掉。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { BiliNotifyError } from '../lib/api.js';
import { applyUnreadTool } from '../lib/tools.js';

const TOOL_TIMEOUT_MS = 30_000;

/** @param {() => Promise<any>} unread */
function fakeClient(unread) {
  return { unread };
}

/** @param {ReturnType<typeof applyUnreadTool>} tool @param {any} value */
function renderText(tool, value) {
  const blocks = tool.output.render({}, value);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'text');
  return blocks[0].text;
}

test('未登录（缺 SESSDATA）返回 loggedIn:false，render 提示先登录', async () => {
  const tool = applyUnreadTool(
    fakeClient(async () => {
      throw new BiliNotifyError('读取「unread」需要登录：没有配置 SESSDATA，只能看公开视频评论');
    }),
    TOOL_TIMEOUT_MS,
  );

  const value = await tool.execute({}, {});

  assert.deepEqual(value, { reply: 0, at: 0, like: 0, sysMsg: 0, loggedIn: false });
  const text = renderText(tool, value);
  assert.match(text, /未登录/);
  assert.doesNotMatch(text, /未读：回复/);
});

test('cookie 过期（bilibili code -101）同样落到未登录分支', async () => {
  const tool = applyUnreadTool(
    fakeClient(async () => {
      throw new BiliNotifyError('账号未登录（cookie 过期或没带 SESSDATA）', { code: -101, status: 200 });
    }),
    TOOL_TIMEOUT_MS,
  );

  const value = await tool.execute({}, {});

  assert.equal(value.loggedIn, false);
  assert.match(renderText(tool, value), /未登录/);
});

test('登录正常时 loggedIn:true，计数与 render 文案保持原样', async () => {
  const tool = applyUnreadTool(
    fakeClient(async () => ({ reply: 7, at: 2, like: 30, sysMsg: 1, raw: {} })),
    TOOL_TIMEOUT_MS,
  );

  const value = await tool.execute({}, {});

  assert.deepEqual(value, { reply: 7, at: 2, like: 30, sysMsg: 1, loggedIn: true });
  assert.equal(renderText(tool, value), '未读：回复 7 · @ 2 · 点赞 30 · 系统 1');
});

test('非登录类错误照旧抛出', async () => {
  const timeout = new BiliNotifyError('请求超时（30000 ms）: https://api.vc.bilibili.com/x/im/web/msgfeed/unread');
  const tool = applyUnreadTool(
    fakeClient(async () => {
      throw timeout;
    }),
    TOOL_TIMEOUT_MS,
  );

  await assert.rejects(tool.execute({}, {}), (thrown) => thrown === timeout);
});
