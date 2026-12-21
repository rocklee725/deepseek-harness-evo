/**
 * 生成符合 DeepSeek Harness 官方 format: 1 规范的插件市场索引 index.json
 * 用法：node scripts/update-market-index.mjs <40位完整CommitSHA>
 */

import { execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = nodePath.dirname(fileURLToPath(import.meta.url));
const repoRoot = nodePath.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(nodePath.join(repoRoot, 'package.json'), 'utf8'));

const rawCommit = (
  process.argv[2] ||
  execSync('git rev-parse HEAD', { cwd: repoRoot, encoding: 'utf8' })
)
  .trim()
  .toLowerCase();

if (!/^[0-9a-f]{40}$/.test(rawCommit)) {
  throw new Error(`无效的 40 位提交 SHA: ${rawCommit}`);
}

const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect width="64" height="64" rx="16" fill="#131418"/>
  <rect x="4" y="4" width="56" height="56" rx="13" stroke="rgba(255,255,255,0.12)" stroke-width="1.5"/>
  <path d="M22 44c0-9 6-14 14-16 6-1.5 10-5 10-10" stroke="#10b981" stroke-width="4" stroke-linecap="round"/>
  <path d="M18 24c4-6 10-8 16-6" stroke="#3b82f6" stroke-width="3.5" stroke-linecap="round"/>
  <circle cx="46" cy="18" r="4" fill="#10b981"/>
  <circle cx="22" cy="44" r="4" fill="#3b82f6"/>
  <circle cx="18" cy="24" r="3" fill="#f3f4f6"/>
</svg>`;

const iconDataUrl = `data:image/svg+xml;base64,${Buffer.from(iconSvg, 'utf8').toString('base64')}`;

const indexDoc = {
  format: 1,
  title: {
    en: 'DSH-Evo Personal Plugin Index',
    zh: 'DSH-Evo 个人插件源',
  },
  description: {
    en: 'Self-evolving plugin bundle for DeepSeek Harness with Magpie t2/t1/t0 routing and native sidebar workbench.',
    zh: '面向 DeepSeek Harness 的递归进化插件源，内置 Magpie t2/t1/t0 排班开关与左侧「进化中心」操作台。',
  },
  metadata: {
    categories: {
      evolution: {
        title: { en: 'Self-Evolution', zh: '进化与省钱' },
      },
    },
    labels: {
      'flash-saver': {
        title: { en: 'Flash Cost Saver', zh: '省 Token' },
      },
      'self-evolution': {
        title: { en: 'Self-Evolution', zh: '递归进化' },
      },
      'magpie-routing': {
        title: { en: 'Magpie Routing', zh: 'Magpie 路由' },
      },
    },
  },
  plugins: [
    {
      name: pkg.name,
      title: {
        en: 'DSH-Evo Center',
        zh: 'DSH-Evo 进化中心',
      },
      description: {
        en: 'Weak-Model-First self-evolving bundle for DeepSeek Harness: skills loop, FTS5 memory, failure vaccines, skill compiler, Magpie t2/t1/t0 roster, and 3-level autonomy workbench.',
        zh: '弱模型优先的 DSH 递归进化套件：渐进式技能手册、FTS5 分层记忆、失败疫苗、Skill-to-Code 编译、Magpie t2/t1/t0 三岗位开关与左侧原生「进化中心」操作台。',
      },
      icon: iconDataUrl,
      author: 'rocklee725',
      homepage: 'https://github.com/rocklee725/deepseek-harness-evo',
      repository: {
        url: 'https://github.com/rocklee725/deepseek-harness-evo',
      },
      metadata: {
        category: 'evolution',
        labels: ['flash-saver', 'self-evolution', 'magpie-routing'],
      },
      versions: [
        {
          version: pkg.version,
          publishTimestamp: Math.floor(Date.now() / 1000),
          source: {
            type: 'git',
            url: 'https://github.com/rocklee725/deepseek-harness-evo',
            commit: rawCommit,
          },
          engines: {
            dsh: pkg.engines?.dsh ?? '>=0.2.1-rc.1',
          },
        },
      ],
    },
  ],
};

const outPath = nodePath.join(repoRoot, 'index.json');
fs.writeFileSync(outPath, `${JSON.stringify(indexDoc, null, 2)}\n`, 'utf8');
console.log(`Updated index.json -> v${pkg.version} @ ${rawCommit}`);
