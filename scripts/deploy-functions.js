#!/usr/bin/env node
/**
 * 云函数一键部署脚本（绕开微信开发者工具 CLI 的打包缺陷）
 *
 * 背景：微信开发者工具 CLI 的 `cloud functions deploy` 只是把任务转给 IDE 主进程，
 * IDE 打包时会遍历云函数目录，遇到子目录会抛 `EISDIR: illegal operation on a directory, read`。
 * 本脚本改用官方 CloudBase CLI（`tcb fn deploy --deployMode zip`），走标准 zip 上传，
 * 完整保留 `lib/`、`order_service/` 这类子目录结构。
 *
 * 用法：
 *   node scripts/deploy-functions.js              # 部署 cloudbaserc.json 里的全部函数
 *   node scripts/deploy-functions.js wxpayFunctions # 只部署指定函数
 *   node scripts/deploy-functions.js --triggers    # 只同步定时触发器
 *
 * 前置：`npx @cloudbase/cli login`（或 tcb login）完成一次登录，凭证存在 ~/.config/.cloudbase/auth.json
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const IS_WIN = process.platform === 'win32';
const RC_PATH = path.join(ROOT, 'cloudbaserc.json');

function fail(message) {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

function loadConfig() {
  if (!fs.existsSync(RC_PATH)) {
    fail('找不到 cloudbaserc.json，无法确定 envId 与函数列表');
  }
  let rc;
  try {
    rc = JSON.parse(fs.readFileSync(RC_PATH, 'utf8'));
  } catch (err) {
    fail(`cloudbaserc.json 解析失败：${err.message}`);
  }
  if (!rc.envId) fail('cloudbaserc.json 缺少 envId');
  if (!Array.isArray(rc.functions) || rc.functions.length === 0) {
    fail('cloudbaserc.json 缺少 functions 列表');
  }
  return rc;
}

/** 优先用仓库内已安装的 CLI，其次回退到 npx */
function resolveCli() {
  const binDir = path.join(ROOT, '.workbuddy', 'tools', 'node_modules', '.bin');
  const candidates = IS_WIN
    ? [path.join(binDir, 'tcb.cmd'), path.join(binDir, 'tcb')]
    : [path.join(binDir, 'tcb')];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return { command: `"${candidate}"`, viaNpx: false };
    }
  }
  return { command: 'npx --yes @cloudbase/cli@3', viaNpx: true };
}

function run(args, { capture = false } = {}) {
  const cli = resolveCli();
  const full = `${cli.command} ${args.join(' ')}`;
  const result = spawnSync(full, {
    cwd: ROOT,
    shell: true,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
  });
  if (capture) {
    return {
      ok: result.status === 0,
      stdout: result.stdout || '',
      stderr: result.stderr || '',
    };
  }
  if (result.error) fail(`调用 CLI 失败：${result.error.message}`);
  return { ok: result.status === 0 };
}

function deployOne(fn, envId) {
  const dir = path.join(ROOT, 'cloudfunctions', fn.name);
  if (!fs.existsSync(dir)) {
    console.warn(`⚠ 跳过 ${fn.name}：目录不存在 ${dir}`);
    return false;
  }

  const args = [
    'fn deploy', fn.name,
    '--dir', `"${dir}"`,
    '-e', envId,
    '--force',
    '--install-dependency true',
    '--deployMode zip',
  ];
  // timeout / memorySize 由 cloudbaserc.json 的 functions[] 配置带入，CLI 没有对应参数

  console.log(`\n▶ 部署 ${fn.name} …`);
  const { ok } = run(args);
  console.log(ok ? `✔ ${fn.name} 部署成功` : `✖ ${fn.name} 部署失败`);
  return ok;
}

function syncTriggers(fn, envId) {
  if (!Array.isArray(fn.triggers) || fn.triggers.length === 0) return true;
  let allOk = true;
  for (const trigger of fn.triggers) {
    const args = [
      'fn trigger create', fn.name,
      '--trigger-name', trigger.name,
      '--cron', `"${trigger.config}"`,
      '-e', envId,
      '--json',
    ];
    const res = run(args, { capture: true });
    // 已存在视为成功（幂等）
    const duplicated = /exist|已存在|重复/i.test(res.stdout + res.stderr);
    if (res.ok || duplicated) {
      console.log(`✔ 触发器 ${fn.name}/${trigger.name} 就绪`);
    } else {
      console.warn(`⚠ 触发器 ${fn.name}/${trigger.name} 创建失败：${(res.stderr || res.stdout).trim().slice(0, 200)}`);
      allOk = false;
    }
  }
  return allOk;
}

function printAuthHint() {
  const authPath = path.join(process.env.USERPROFILE || process.env.HOME || '', '.config', '.cloudbase', 'auth.json');
  if (!fs.existsSync(authPath)) {
    console.warn('\n⚠ 未检测到 CloudBase 登录凭证，请先执行：');
    console.warn('   npx @cloudbase/cli login --flow web\n');
    return;
  }
  let stored;
  try {
    stored = JSON.parse(fs.readFileSync(authPath, 'utf8'));
  } catch (err) {
    return;
  }
  const expired = stored && stored.credential && Number(stored.credential.expired);
  if (expired && expired * 1000 < Date.now()) {
    console.warn('\n⚠ CloudBase 登录已过期，请重新登录：npx @cloudbase/cli login --flow web\n');
  }
}

function main() {
  const argv = process.argv.slice(2);
  const onlyTriggers = argv.includes('--triggers');
  const names = argv.filter((arg) => !arg.startsWith('--'));

  const rc = loadConfig();
  const targets = names.length
    ? rc.functions.filter((fn) => names.includes(fn.name))
    : rc.functions;

  if (targets.length === 0) {
    fail(`未匹配到函数：${names.join(', ')}\n可用：${rc.functions.map((f) => f.name).join(', ')}`);
  }

  printAuthHint();
  console.log(`环境：${rc.envId}`);
  console.log(`目标：${targets.map((f) => f.name).join(', ')}`);

  const failures = [];

  if (!onlyTriggers) {
    for (const fn of targets) {
      if (!deployOne(fn, rc.envId)) failures.push(fn.name);
    }
  }

  for (const fn of targets) {
    if (!syncTriggers(fn, rc.envId)) failures.push(`${fn.name} (trigger)`);
  }

  if (failures.length > 0) {
    console.error(`\n部署完成，但有失败项：${failures.join(', ')}`);
    process.exit(1);
  }
  console.log('\n全部完成。');
}

main();
