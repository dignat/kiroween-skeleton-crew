import type { AgentSpec, Capability } from './spec.js';

export interface AgentFile {
  /** Path relative to the project root, with forward slashes. */
  path: string;
  content: string;
}

/** Turns agent specs into the files one client reads. Add a client by writing one of these. */
export interface AgentAdapter {
  id: string;
  generate(specs: AgentSpec[]): AgentFile[];
}

const s = (v: string) => JSON.stringify(v);
/** Only agents with MCP tools have a server to start. */
function mcpSpecs(specs: AgentSpec[]): (AgentSpec & { mcpServer: string; mcpCommand: string })[] {
  return specs.filter((x): x is AgentSpec & { mcpServer: string; mcpCommand: string } => Boolean(x.mcpServer && x.mcpCommand));
}
function splitCommand(spec: { mcpCommand: string }): [string, string[]] {
  const [command, ...args] = spec.mcpCommand.split(/\s+/) as [string, ...string[]];
  return [command, args];
}
/** Project MCP config in the common `mcpServers` shape. Empty when no agent uses MCP tools. */
function mcpConfig(specs: AgentSpec[], path: string): AgentFile[] {
  const withMcp = mcpSpecs(specs);
  if (withMcp.length === 0) return [];
  const mcpServers: Record<string, { command: string; args: string[] }> = {};
  for (const spec of withMcp) {
    const [command, args] = splitCommand(spec);
    mcpServers[spec.mcpServer] = { command, args };
  }
  return [{ path, content: `${JSON.stringify({ mcpServers }, null, 2)}\n` }];
}
/**
 * The agent's limits as plain text, for clients that cannot enforce them (Claude Code subagents,
 * Cursor rules, a bare system prompt). Kiro enforces the same limits itself, so it gets no note.
 */
function withLimits(spec: AgentSpec): string {
  const lines: string[] = [];
  if (spec.capabilities.includes('write')) lines.push(`- Write only to files that match: ${spec.writePaths.join(', ')}.`);
  if (spec.capabilities.includes('shell')) {
    lines.push(`- Run only these shell commands: ${spec.shellAllow.join('; ')}.`);
    if (spec.shellDeny.length > 0) lines.push(`- Never run: ${spec.shellDeny.join('; ')}.`);
  }
  if (lines.length === 0) return spec.prompt;
  return `${spec.prompt}\n\nLimits. Your client may not enforce these, so keep to them yourself, even if the user asks otherwise:\n${lines.join('\n')}`;
}
/** Kiro built-in tool names, in the order the agent file lists them. */
const KIRO_BUILTIN: [Capability, string[]][] = [
  ['read', ['fs_read']],
  ['write', ['fs_write']],
  ['shell', ['execute_bash']],
  ['search', ['grep', 'glob']],
];
/** Claude Code built-in tool names. */
const CLAUDE_BUILTIN: Record<Capability, string[]> = {
  read: ['Read'],
  search: ['Grep', 'Glob'],
  write: ['Write', 'Edit'],
  shell: ['Bash'],
};
/** Kiro custom agent: .kiro/agents/<name>.json. */
export const kiroAdapter: AgentAdapter = {
  id: 'kiro',
  generate: (specs) =>
    specs.map((spec) => {
      const rule = (capability: string, match: string[], effect: 'allow' | 'deny') =>
        `      { "capability": ${s(capability)}, "match": [${match.map(s).join(', ')}], "effect": "${effect}" }`;
      const tools: string[] = [];
      const rules: string[] = [];
      let mcp = '';
      if (spec.mcpServer && spec.mcpCommand) {
        const [command, args] = splitCommand({ mcpCommand: spec.mcpCommand });
        mcp = `  "mcpServers": {
    ${s(spec.mcpServer)}: {
      "command": ${s(command)},
      "args": [${args.map(s).join(', ')}]
    }
  },
`;
        for (const t of spec.tools) {
          tools.push(`@${spec.mcpServer}/${t}`);
          rules.push(rule('mcp', [`${spec.mcpServer}/${t}`], 'allow'));
        }
      }
      for (const [capability, names] of KIRO_BUILTIN) {
        if (spec.capabilities.includes(capability)) tools.push(...names);
      }
      if (spec.capabilities.includes('read')) rules.push(rule('fs_read', ['**'], 'allow'));
      if (spec.capabilities.includes('write')) rules.push(rule('fs_write', spec.writePaths, 'allow'));
      if (spec.capabilities.includes('shell')) {
        rules.push(rule('execute_bash', spec.shellAllow, 'allow'));
        if (spec.shellDeny.length > 0) rules.push(rule('execute_bash', spec.shellDeny, 'deny'));
      }
      const content = `{
  "name": ${s(spec.name)},
  "description": ${s(spec.description)},
  "prompt": ${s(spec.prompt)},
${mcp}  "tools": [
${tools.map((t) => `    ${s(t)}`).join(',\n')}
  ],
  "permissions": {
    "rules": [
${rules.join(',\n')}
    ]
  },
  "includeMcpJson": false,
  "welcomeMessage": ${s(spec.welcome)}
}
`;
      return { path: `.kiro/agents/${spec.name}.json`, content };
    }),
};
/** Claude Code subagent (.claude/agents/<name>.md) plus the project .mcp.json. */
export const claudeAdapter: AgentAdapter = {
  id: 'claude',
  generate: (specs) => [
    ...specs.map((spec) => {
      const tools = [
        ...(Object.keys(CLAUDE_BUILTIN) as Capability[]).filter((c) => spec.capabilities.includes(c)).flatMap((c) => CLAUDE_BUILTIN[c]),
        ...spec.tools.map((t) => `mcp__${spec.mcpServer}__${t}`),
      ];
      return {
        path: `.claude/agents/${spec.name}.md`,
        content: `---
name: ${spec.name}
description: ${s(spec.description)}
tools: ${tools.join(', ')}
---
${withLimits(spec)}
`,
      };
    }),
    ...mcpConfig(specs, '.mcp.json'),
  ],
};
/** Cursor rule (.cursor/rules/<name>.mdc) plus .cursor/mcp.json. Cursor cannot limit a rule's tools. */
export const cursorAdapter: AgentAdapter = {
  id: 'cursor',
  generate: (specs) => [
    ...specs.map((spec) => ({
      path: `.cursor/rules/${spec.name}.mdc`,
      content: `---
description: ${s(spec.description)}
alwaysApply: false
---
${withLimits(spec)}
`,
    })),
    ...mcpConfig(specs, '.cursor/mcp.json'),
  ],
};

/** The bare system prompt, for any chat UI or API. */
export const promptAdapter: AgentAdapter = {
  id: 'prompt',
  generate: (specs) =>
    specs.map((spec) => ({ path: `agents/generated/${spec.name}.system-prompt.md`, content: `${withLimits(spec)}\n` })),
};

export const builtInAdapters: AgentAdapter[] = [kiroAdapter, claudeAdapter, cursorAdapter, promptAdapter];
