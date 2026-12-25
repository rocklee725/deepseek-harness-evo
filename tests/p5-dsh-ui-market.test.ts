import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import * as vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { createEvoRuntime, type EvoRuntime } from '../src/index.js';

function createTempEvoRoot(): string {
  return fs.mkdtempSync(nodePath.join(os.tmpdir(), 'dsh-evo-p5-'));
}

describe('DSH-Evo P5 侧边栏操作台、CORS 与发现页索引验收测试', () => {
  let evoRoot: string;
  let runtime: EvoRuntime | undefined;

  beforeEach(() => {
    evoRoot = createTempEvoRoot();
  });

  afterEach(async () => {
    if (runtime) {
      await runtime.dashboard.stop();
      runtime.close();
      runtime = undefined;
    }
    fs.rmSync(evoRoot, { recursive: true, force: true });
  });

  it('1. 本地看板 API 移除通配 CORS，强制校验 Bearer Token、客户端头与同源 Origin', async () => {
    runtime = createEvoRuntime(evoRoot);
    const { url, authToken } = await runtime.dashboard.start(0);

    const unauthRes = await fetch(`${url}/api/overview`, {
      headers: { 'X-DSH-Plugin-Client': 'dsh-evo-bundle' },
    });
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get('access-control-allow-origin')).toBeNull();

    const noClientRes = await fetch(`${url}/api/overview`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect(noClientRes.status).toBe(403);

    const badOriginRes = await fetch(`${url}/api/overview`, {
      headers: {
        Authorization: `Bearer ${authToken}`,
        'X-DSH-Plugin-Client': 'dsh-evo-bundle',
        Origin: 'https://evil.example',
      },
    });
    expect(badOriginRes.status).toBe(403);

    const getRes = await fetch(`${url}/api/overview`, {
      headers: {
        Authorization: `Bearer ${authToken}`,
        'X-DSH-Plugin-Client': 'dsh-evo-bundle',
      },
    });
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('2. client.js 在模拟 DSH __ModuleLoader__ 中正确注册侧边栏「进化中心」、主页面与设置页且仅用纯下拉框', () => {
    const repoRoot = nodePath.resolve(import.meta.dirname, '..');
    const clientCode = fs.readFileSync(nodePath.join(repoRoot, 'client.js'), 'utf8');

    // 验证源码严格只用 <select> 下拉，不包含 <input> 或 <datalist>
    expect(clientCode).toContain('"select"');
    expect(clientCode).not.toContain('"input"');
    expect(clientCode).not.toContain('datalist');

    let loadedEntry: { id: string; factory: (req: (id: string) => unknown) => any } | undefined;
    const registeredSlots: Array<{ name: string; id?: string; key?: string; label?: string }> = [];

    const mockReact = {
      Fragment: Symbol('Fragment'),
      createElement: () => ({}),
      useState: (init: any) => [typeof init === 'function' ? init() : init, () => {}],
      useEffect: () => {},
      useCallback: (fn: any) => fn,
      useMemo: (fn: any) => fn(),
    };

    const mockSlots = {
      inject: (_name: string, fn: () => void) => fn(),
      register: (meta: { name: string; id?: string; key?: string; label?: string }) => {
        registeredSlots.push(meta);
        return () => {};
      },
    };

    const sandbox = {
      window: {
        __ModuleLoader__: {
          load(entry: { id: string; factory: (req: (id: string) => unknown) => any }) {
            loadedEntry = entry;
          },
        },
      },
      document: {
        getElementById: () => null,
        createElement: () => ({ id: '', textContent: '' }),
        head: { appendChild: () => {} },
      },
      console,
      fetch: async () => ({ ok: true, json: async () => ({}) }),
      setTimeout,
      clearTimeout,
    };

    vm.runInNewContext(clientCode, sandbox, { filename: 'client.js' });
    expect(loadedEntry).toBeDefined();
    expect(loadedEntry!.id).toBe('dsh-evo-bundle');

    const mod = loadedEntry!.factory((id: string) => {
      if (id === 'react') return mockReact;
      throw new Error(`unexpected require: ${id}`);
    });
    expect(Array.isArray(mod.inject)).toBe(true);
    expect(mod.inject).toContain('slots');

    const ctx = {
      get: (key: string) => (key === 'slots' ? mockSlots : undefined),
      effect: (cb: () => void) => cb(),
    };
    mod.apply(ctx);

    const sidebar = registeredSlots.find((s) => s.name === 'sidebar.panellist');
    expect(sidebar?.id).toBe('dsh-evo');
    expect(sidebar?.label).toBe('进化中心');

    const main = registeredSlots.find((s) => s.name === 'main');
    expect(main?.key).toBe('dsh-evo');

    const cfg = registeredSlots.find((s) => s.name === 'plugins.bundle.config');
    expect(cfg?.key).toBe('dsh-evo-bundle');
  });

  it('3. package.json + cordis.patch.yml 14 行与 dsh.client / ./client 规范校验', async () => {
    const repoRoot = nodePath.resolve(import.meta.dirname, '..');
    const pkg = JSON.parse(fs.readFileSync(nodePath.join(repoRoot, 'package.json'), 'utf8')) as {
      version: string;
      exports: Record<string, any>;
      dsh: { bundle: { patch: string }; client: { platform: string; inject: string[] } };
    };

    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.exports['./client']).toBe('./client.js');
    expect(fs.existsSync(nodePath.join(repoRoot, 'client.js'))).toBe(true);
    expect(pkg.dsh.client.platform).toBe('web');
    expect(pkg.dsh.client.inject).toContain('@deepseek-ai/dsh-client-ui-slots');

    const patchDoc = parseYaml(
      fs.readFileSync(nodePath.join(repoRoot, pkg.dsh.bundle.patch), 'utf8')
    ) as Array<{ insert?: Array<{ id: string; name: string }> }>;
    const rows = patchDoc[0]?.insert ?? [];
    expect(rows.length).toBeGreaterThanOrEqual(14);
    expect(rows.some((r) => r.id === 'dsh-evo-bundle' && r.name === 'dsh-evo-bundle')).toBe(true);

    // 验证根模块导出 apply 与 name
    const rootMod = (await import('../src/index.js')) as {
      name?: string;
      apply?: (ctx: unknown) => unknown;
    };
    expect(rootMod.name).toBe('dsh-evo-bundle');
    expect(typeof rootMod.apply).toBe('function');
  });

  it('4. index.json 严格符合 DSH 官方 format: 1 插件索引规范', () => {
    const repoRoot = nodePath.resolve(import.meta.dirname, '..');
    const idxPath = nodePath.join(repoRoot, 'index.json');
    expect(fs.existsSync(idxPath)).toBe(true);

    const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8')) as {
      format: number;
      title: { en: string; zh?: string };
      plugins: Array<{
        name: string;
        icon?: string;
        versions: Array<{
          version: string;
          publishTimestamp: number;
          source: { type: string; url: string; commit: string };
        }>;
      }>;
    };

    expect(idx.format).toBe(1);
    expect(typeof idx.title.en).toBe('string');
    expect(idx.plugins.length).toBeGreaterThanOrEqual(1);

    const entry = idx.plugins[0]!;
    expect(entry.name).toBe('dsh-evo-bundle');
    expect(entry.icon?.startsWith('data:image/svg+xml;base64,')).toBe(true);
    expect((entry.icon ?? '').length).toBeLessThan(32 * 1024);

    const pkg = JSON.parse(fs.readFileSync(nodePath.join(repoRoot, 'package.json'), 'utf8')) as {
      version: string;
    };
    const ver = entry.versions[0]!;
    expect(ver.version).toBe(pkg.version);
    expect(ver.publishTimestamp).toBeGreaterThan(1_700_000_000);
    expect(ver.source.type).toBe('git');
    expect(ver.source.url).toBe('https://github.com/rocklee725/deepseek-harness-evo');
    expect(ver.source.commit).toMatch(/^[0-9a-f]{40}$/);
  });
});
