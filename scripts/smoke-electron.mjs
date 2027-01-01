import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const electronPath = require('electron');

const logs = [];
const failures = [];
let pageErrors = [];

function log(message) {
  console.log(`[smoke] ${message}`);
}

function fail(message) {
  failures.push(message);
  console.error(`[smoke] ✗ ${message}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.waiters = [];
  }

  async open() {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 10000);
      this.ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      this.ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('CDP WebSocket 连接失败'));
      });
    });
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const item = this.pending.get(message.id);
        if (!item) return;
        this.pending.delete(message.id);
        if (message.error) item.reject(new Error(message.error.message || 'CDP 命令失败'));
        else item.resolve(message.result);
        return;
      }
      if (message.method) {
        this.events.push(message);
        this.waiters = this.waiters.filter((waiter) => {
          if (waiter.method !== message.method) return true;
          clearTimeout(waiter.timer);
          waiter.resolve(message.params);
          return false;
        });
        if (message.method === 'Runtime.exceptionThrown') {
          const details = message.params?.exceptionDetails;
          const text =
            details?.exception?.description ||
            details?.text ||
            '渲染进程抛出未捕获异常';
          pageErrors.push(text);
        } else if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
          const text = (message.params.args || [])
            .map((arg) => arg.value ?? arg.description ?? '')
            .join(' ')
            .trim();
          if (text) pageErrors.push(text);
        } else if (
          message.method === 'Log.entryAdded' &&
          message.params?.entry?.level === 'error' &&
          message.params?.entry?.source === 'javascript'
        ) {
          pageErrors.push(message.params.entry.text || 'javascript error');
        }
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 命令超时: ${method}`));
      }, 15000);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(
      result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text ||
        '页面脚本执行失败',
    );
  }
  return result.result?.value;
}

async function waitFor(cdp, expression, description, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = await evaluate(cdp, expression);
      if (value) return value;
    } catch {
      /* 页面加载中，继续重试 */
    }
    await sleep(200);
  }
  throw new Error(`等待超时：${description}`);
}

async function assertNoCrash(cdp, stage) {
  const crashed = await evaluate(
    cdp,
    `!!document.querySelector('.crash-screen')`,
  );
  if (crashed) {
    const text = await evaluate(
      cdp,
      `document.querySelector('.crash-screen')?.innerText?.slice(0, 500) || ''`,
    );
    throw new Error(`${stage} 触发 ErrorBoundary 崩溃：${text}`);
  }
}

async function main() {
  const distIndex = path.join(root, 'dist', 'index.html');
  const mainEntry = path.join(root, 'dist-electron', 'main.js');
  if (!fs.existsSync(distIndex) || !fs.existsSync(mainEntry)) {
    throw new Error('未找到构建产物，请先运行 pnpm build-web');
  }

  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'anke-smoke-'));
  let child = null;
  let cdp = null;
  try {
    for (const entry of ['dist', 'dist-electron', 'package.json', 'icon.png']) {
      const source = path.join(root, entry);
      if (!fs.existsSync(source)) continue;
      fs.cpSync(source, path.join(tmpRoot, entry), { recursive: true });
    }
    log(`隔离临时目录：${tmpRoot}`);

    const port = await getFreePort();
    child = spawn(
      electronPath,
      [tmpRoot, `--remote-debugging-port=${port}`, '--remote-allow-origins=*'],
      {
        cwd: tmpRoot,
        env: {
          ...process.env,
          ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
          ANKE_DATA_DIR: path.join(tmpRoot, 'data'),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    child.stdout.on('data', (chunk) => logs.push(String(chunk)));
    child.stderr.on('data', (chunk) => logs.push(String(chunk)));

    const deadline = Date.now() + 30000;
    let pageTarget = null;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`Electron 提前退出，退出码 ${child.exitCode}`);
      }
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`);
        if (response.ok) {
          const targets = await response.json();
          pageTarget = targets.find(
            (target) => target.type === 'page' && target.webSocketDebuggerUrl,
          );
          if (pageTarget) break;
        }
      } catch {
        /* CDP 端口尚未就绪 */
      }
      await sleep(250);
    }
    if (!pageTarget) throw new Error('等待 Electron CDP 页面目标超时');

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Log.enable');

    await cdp.send('Page.reload', { ignoreCache: true });
    await waitFor(
      cdp,
      `document.body?.innerText?.includes('新建安科') && document.querySelector('#root')?.childElementCount > 0`,
      '首页渲染',
      20000,
    );
    await assertNoCrash(cdp, '首页');
    log('✓ 启动并渲染首页');

    await evaluate(
      cdp,
      `(() => {
        const button = [...document.querySelectorAll('button')].find((el) =>
          (el.textContent || '').includes('新建安科'),
        );
        if (!button) return false;
        button.click();
        return true;
      })()`,
    );
    await waitFor(
      cdp,
      `!!document.querySelector('input[placeholder="给你的安科起个名字"]')`,
      '新建作品弹窗',
    );
    await evaluate(
      cdp,
      `(() => {
        const input = document.querySelector('input[placeholder="给你的安科起个名字"]');
        if (!input) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, '冒烟测试作品');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`,
    );
    await evaluate(
      cdp,
      `(() => {
        const button = [...document.querySelectorAll('button')].find((el) =>
          (el.textContent || '').includes('创建并进入'),
        );
        if (!button) return false;
        button.click();
        return true;
      })()`,
    );
    await waitFor(
      cdp,
      `document.body.innerText.includes('冒烟测试作品')`,
      '进入编辑页',
      20000,
    );
    log('✓ 通过「新建安科」创建作品并进入编辑页');

    // 新建作品默认没有卷/章/节；通过渲染层数据库桥补一组测试结构后重载，
    // 再从首页作品卡片进入已有正文的编辑页，以覆盖真实编辑/阅读渲染链路。
    await evaluate(
      cdp,
      `(async () => {
        const stories = await window.dbAPI.listStories();
        const story = stories.find((item) => item.title === '冒烟测试作品');
        if (!story) throw new Error('未找到测试作品');
        let volumes = await window.dbAPI.listVolumes(story.id);
        let volume = volumes[0];
        if (!volume) volume = await window.dbAPI.createVolume({ story_id: story.id, title: '第一卷' });
        let chapters = await window.dbAPI.listChapters(story.id);
        let chapter = chapters[0];
        if (!chapter) {
          chapter = await window.dbAPI.createChapter({
            story_id: story.id,
            volume_id: volume.id,
            title: '第一章',
          });
        }
        let sections = await window.dbAPI.listSections(chapter.id);
        if (!sections[0]) {
          await window.dbAPI.createSection({
            chapter_id: chapter.id,
            title: '第1节',
            content: '<p>冒烟测试正文</p>',
            bbcode: '冒烟测试正文',
          });
        }
        location.reload();
        return true;
      })()`,
    );

    await waitFor(
      cdp,
      `document.body.innerText.includes('新建安科') && !!document.querySelector('.an-card')`,
      '重载后首页作品卡片',
      20000,
    );
    const cardClicked = await evaluate(
      cdp,
      `(() => {
        const card = [...document.querySelectorAll('.an-card')].find((el) =>
          (el.textContent || '').includes('冒烟测试作品'),
        );
        if (!card) return false;
        card.click();
        return true;
      })()`,
    );
    if (!cardClicked) throw new Error('未找到测试作品卡片');
    await waitFor(
      cdp,
      `!!document.querySelector('.toolbar-btn') && document.body.innerText.includes('冒烟测试作品')`,
      '编辑页渲染',
      20000,
    );
    await assertNoCrash(cdp, '编辑页');
    log('✓ 打开已有节的编辑页');

    const readerClicked = await evaluate(
      cdp,
      `(() => {
        const button = document.querySelector('[title="阅读模式"]');
        if (!button) return false;
        button.click();
        return true;
      })()`,
    );
    if (!readerClicked) throw new Error('未找到阅读模式入口按钮');
    await waitFor(
      cdp,
      `!!document.querySelector('.reader-toolbar') && document.body.innerText.includes('冒烟测试作品')`,
      '阅读页渲染',
      20000,
    );
    await assertNoCrash(cdp, '阅读页');
    log('✓ 进入阅读页');

    if (pageErrors.length > 0) {
      const uniqueErrors = [...new Set(pageErrors)];
      for (const error of uniqueErrors) fail(`页面错误：${error.slice(0, 300)}`);
    }

    if (failures.length > 0) {
      throw new Error(`冒烟失败：${failures.join('；')}`);
    }
    log('全部通过（首页 / 编辑页 / 阅读页，无渲染异常与 console error）');
  } finally {
    cdp?.close();
    if (child && child.exitCode === null) {
      if (process.platform === 'win32' && child.pid) {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
        });
      } else {
        child.kill('SIGTERM');
      }
      await sleep(400);
    }
    await fsp.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

main().catch((error) => {
  console.error(`[smoke] 失败：${error instanceof Error ? error.message : String(error)}`);
  if (logs.length > 0) {
    const tail = logs.join('').split(/\r?\n/).filter(Boolean).slice(-30).join('\n');
    if (tail) console.error(`[smoke] Electron 日志尾部：\n${tail}`);
  }
  process.exitCode = 1;
});