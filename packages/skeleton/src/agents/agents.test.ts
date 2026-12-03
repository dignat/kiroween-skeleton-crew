import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { generateAgentFiles, formatAgentSpec, mergeMcpConfig, parseAgentSpec, type AgentSpec } from './index.js';
import { runCli } from './cli.js';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (p: string) => readFileSync(join(repoRoot, p), 'utf8');

const word = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 .,'!?-]{0,30}[A-Za-z0-9]$/);
const specArb: fc.Arbitrary<AgentSpec> = fc.record({
  name: fc.stringMatching(/^[a-z][a-z0-9-]{0,15}$/),
  description: word,
  welcome: word,
  mcpServer: fc.stringMatching(/^[a-z][a-z0-9-]{0,15}$/),
  mcpCommand: fc.stringMatching(/^[a-z]+ [a-z./-]+$/),
  tools: fc.uniqueArray(fc.stringMatching(/^[a-z][a-z0-9_]{0,15}$/), { minLength: 1, maxLength: 6 }),
  capabilities: fc.constant([]),
  writePaths: fc.constant([]),
  shellAllow: fc.constant([]),
  shellDeny: fc.constant([]),
  prompt: fc.string({ minLength: 1 }).filter((s) => !s.includes('\r') && !s.endsWith('\n')),
});

describe('agent spec', () => {
  it('format then parse returns the same spec', () => {
    fc.assert(
      fc.property(specArb, (spec) => {
        expect(parseAgentSpec(formatAgentSpec(spec))).toEqual(spec);
      }),
    );
  });

  it('rejects a prefixed tool name, a missing front matter and a bad agent name', () => {
    const base = '---\nname: a\ndescription: d\nwelcome: w\nmcp_server: a\nmcp_command: node x.cjs\ntools:\n  - detect_objects\n---\nhi\n';
    expect(() => parseAgentSpec(base.replace('detect_objects', '@a/detect_objects'))).toThrow(/snake_case/);
    expect(() => parseAgentSpec(base.replace('name: a', 'name: Bad_Name'))).toThrow(/kebab-case/);
    expect(() => parseAgentSpec('just a prompt')).toThrow(/front matter/);
  });
});

describe('adapters', () => {
  const spec = parseAgentSpec(formatAgentSpec({
    name: 'demo', description: 'Demo agent', welcome: 'Hi', mcpServer: 'demo-server',
    mcpCommand: 'node demo/launch.cjs', tools: ['detect_objects', 'count_objects'], prompt: 'You are a demo.',
    capabilities: [], writePaths: [], shellAllow: [], shellDeny: [],
  }));
  const files = Object.fromEntries(generateAgentFiles([spec]).map((f) => [f.path, f.content]));

  it('writes one file per client format', () => {
    expect(Object.keys(files).sort()).toEqual([
      '.claude/agents/demo.md', '.cursor/mcp.json', '.cursor/rules/demo.mdc', '.kiro/agents/demo.json',
      '.mcp.json', 'agents/generated/demo.system-prompt.md',
    ]);
  });

  it('prefixes tool names the way each client expects', () => {
    expect(files['.claude/agents/demo.md']).toContain('tools: mcp__demo-server__detect_objects, mcp__demo-server__count_objects');
    expect(JSON.parse(files['.kiro/agents/demo.json']!).tools).toEqual(['@demo-server/detect_objects', '@demo-server/count_objects']);
  });

  it('puts the same launcher in every MCP config', () => {
    const expected = { mcpServers: { 'demo-server': { command: 'node', args: ['demo/launch.cjs'] } } };
    expect(JSON.parse(files['.mcp.json']!)).toEqual(expected);
    expect(JSON.parse(files['.cursor/mcp.json']!)).toEqual(expected);
  });

  it('filters by client and rejects an unknown one', () => {
    expect(generateAgentFiles([spec], { only: ['prompt'] }).map((f) => f.path)).toEqual(['agents/generated/demo.system-prompt.md']);
    expect(() => generateAgentFiles([spec], { only: ['nope'] })).toThrow(/Unknown client: nope/);
  });
});

const devSpec: AgentSpec = {
  name: 'builder', description: 'Builds things', welcome: 'Ready', tools: [], prompt: 'You build.',
  capabilities: ['read', 'search', 'write', 'shell'],
  writePaths: ['apps/**', 'agents/**'], shellAllow: ['pnpm test', 'pnpm vitest run *'], shellDeny: ['git push *'],
};
describe('developer agents (no MCP server)', () => {
  const files = Object.fromEntries(generateAgentFiles([devSpec]).map((f) => [f.path, f.content]));
  it('round-trips through the AGENT.md format', () => {
    expect(parseAgentSpec(formatAgentSpec(devSpec))).toEqual(devSpec);
  });
  it('writes no MCP config, because there is no server to start', () => {
    expect(Object.keys(files).sort()).toEqual([
      '.claude/agents/builder.md', '.cursor/rules/builder.mdc', '.kiro/agents/builder.json', 'agents/generated/builder.system-prompt.md',
    ]);
  });
  it('maps abilities and limits to Kiro tools and permission rules', () => {
    const kiro = JSON.parse(files['.kiro/agents/builder.json']!);
    expect(kiro.tools).toEqual(['fs_read', 'fs_write', 'execute_bash', 'grep', 'glob']);
    expect(kiro).not.toHaveProperty('mcpServers');
    expect(kiro.prompt).toBe('You build.');
    expect(kiro.permissions.rules).toEqual([
      { capability: 'fs_read', match: ['**'], effect: 'allow' },
      { capability: 'fs_write', match: ['apps/**', 'agents/**'], effect: 'allow' },
      { capability: 'execute_bash', match: ['pnpm test', 'pnpm vitest run *'], effect: 'allow' },
      { capability: 'execute_bash', match: ['git push *'], effect: 'deny' },
    ]);
  });
  it('maps abilities to Claude Code tools and says the limits in words for clients that cannot enforce them', () => {
    expect(files['.claude/agents/builder.md']).toContain('tools: Read, Grep, Glob, Write, Edit, Bash');
    for (const path of ['.claude/agents/builder.md', '.cursor/rules/builder.mdc', 'agents/generated/builder.system-prompt.md']) {
      expect(files[path], path).toContain('Write only to files that match: apps/**, agents/**.');
      expect(files[path], path).toContain('Never run: git push *.');
    }
  });
  it('keeps a combined agent working: MCP tools and built-in abilities together', () => {
    const both = { ...devSpec, mcpServer: 'srv', mcpCommand: 'node x.cjs', tools: ['t'], capabilities: ['read' as const], writePaths: [], shellAllow: [], shellDeny: [] };
    const out = Object.fromEntries(generateAgentFiles([both]).map((f) => [f.path, f.content]));
    expect(JSON.parse(out['.kiro/agents/builder.json']!).tools).toEqual(['@srv/t', 'fs_read']);
    expect(out['.claude/agents/builder.md']).toContain('tools: Read, mcp__srv__t');
    expect(out['.mcp.json']).toContain('"srv"');
  });
  it('refuses unlimited write or shell access and other unsafe specs', () => {
    const base = '---\nname: a\ndescription: d\nwelcome: w\ncapabilities:\n  - write\nwrite_paths:\n  - apps/**\n---\nhi\n';
    expect(() => parseAgentSpec(base)).not.toThrow();
    expect(() => parseAgentSpec(base.replace('write_paths:\n  - apps/**\n', ''))).toThrow(/needs write_paths/);
    expect(() => parseAgentSpec(base.replace('apps/**', '**'))).toThrow(/too broad/);
    expect(() => parseAgentSpec(base.replace('apps/**', '../x/**'))).toThrow(/too broad/);
    expect(() => parseAgentSpec(base.replace('  - write\nwrite_paths:\n  - apps/**\n', '  - shell\n'))).toThrow(/needs shell_allow/);
    expect(() => parseAgentSpec(base.replace('  - write', '  - shell').replace('write_paths:\n  - apps/**', 'shell_allow:\n  - ls; rm x'))).toThrow(/metacharacter/);
    expect(() => parseAgentSpec(base.replace('  - write', '  - root'))).toThrow(/Unknown capability/);
    expect(() => parseAgentSpec('---\nname: a\ndescription: d\nwelcome: w\n---\nhi\n')).toThrow(/MCP tools or at least one capability/);
    expect(() => parseAgentSpec('---\nname: a\ndescription: d\nwelcome: w\ntools:\n  - t\n---\nhi\n')).toThrow(/mcp_server/);
  });
});

describe('skeleton-agents CLI', () => {
  const run = async (cwd: string, ...argv: string[]) => {
    const err: string[] = [];
    const code = await runCli(argv, { cwd, out: (l) => err.push(l), err: (l) => err.push(l) });
    return { code, text: err.join('\n') };
  };

  it('init, generate and check work together in an empty folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'skeleton-agents-'));
    expect((await run(dir, 'init', 'helper', '--server', 'my-server')).code).toBe(0);
    expect((await run(dir, 'init', 'helper')).text).toMatch(/already exists/);
    expect((await run(dir, 'check')).code).toBe(1);
    expect((await run(dir, 'generate')).code).toBe(0);
    expect((await run(dir, 'check')).code).toBe(0);
    expect(readFileSync(join(dir, '.mcp.json'), 'utf8')).toContain('my-server');
    writeFileSync(join(dir, '.mcp.json'), '{}');
    expect((await run(dir, 'check')).text).toMatch(/out of date: \.mcp\.json/);
  });

  it('merges into an existing .mcp.json and keeps servers you added', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'skeleton-agents-'));
    await run(dir, 'init', 'helper', '--server', 'mine');
    writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ other: 1, mcpServers: { theirs: { command: 'x', args: [] } } }));
    expect((await run(dir, 'generate')).code).toBe(0);
    const merged = JSON.parse(readFileSync(join(dir, '.mcp.json'), 'utf8'));
    expect(Object.keys(merged.mcpServers).sort()).toEqual(['mine', 'theirs']);
    expect(merged.other).toBe(1);
    expect((await run(dir, 'check')).code).toBe(0);
    writeFileSync(join(dir, '.mcp.json'), 'not json');
    expect((await run(dir, 'generate')).text).toMatch(/not valid JSON/);
  });

  it('fails clearly without an agents folder or with a mismatched name', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'skeleton-agents-'));
    expect((await run(dir, 'generate')).text).toMatch(/skeleton-agents init/);
    await run(dir, 'init', 'one');
    mkdirSync(join(dir, 'agents', 'two'));
    writeFileSync(join(dir, 'agents', 'two', 'AGENT.md'), readFileSync(join(dir, 'agents', 'one', 'AGENT.md'), 'utf8'));
    expect((await run(dir, 'generate')).text).toMatch(/name must match the folder/);
  });
});

describe('this repo', () => {
  it('committed agent files are what the specs generate', () => {
    // Every spec under agents/, so adding an app does not break this test.
    const specs = readdirSync(join(repoRoot, 'agents'), { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(repoRoot, 'agents', d.name, 'AGENT.md')))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((d) => parseAgentSpec(read(`agents/${d.name}/AGENT.md`)));
    expect(specs.length).toBeGreaterThan(0);
    for (const file of generateAgentFiles(specs)) {
      const committed = read(file.path);
      // MCP configs are merged (the CLI keeps servers in place), so compare what `generate` would write.
      const expected = file.path.endsWith('mcp.json') ? mergeMcpConfig(committed, file.content) : file.content;
      expect(committed, file.path).toBe(expected);
    }
  });
});
