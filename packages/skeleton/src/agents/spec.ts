// Neutral agent spec: one AGENT.md per agent, turned into client-specific files by adapters.
// The Markdown body is a plain system prompt that works with any LLM. The front matter is a
// small fixed block, parsed by hand so the package needs no YAML dependency.
//
// An agent can have two kinds of reach, alone or together:
//  - MCP tools of one server (`mcp_server`, `mcp_command`, `tools`), for app agents.
//  - Built-in abilities (`capabilities`) with explicit limits, for developer agents that edit files
//    and run commands. The limits are deny-by-default: `write` needs `write_paths`, `shell` needs
//    `shell_allow`.
export type Capability = 'read' | 'search' | 'write' | 'shell';
export const CAPABILITIES: readonly Capability[] = ['read', 'search', 'write', 'shell'];
export interface AgentSpec {
  name: string;
  description: string;
  /** Message shown when the agent starts, in clients that support one. */
  welcome: string;
  /** Name of the MCP server the agent uses. Absent for agents with no MCP tools. */
  mcpServer?: string;
  /** Launcher command; the first word is the command, the rest are its args. */
  mcpCommand?: string;
  /** Bare tool names exactly as the MCP server defines them (no client prefix). Empty without an MCP server. */
  tools: string[];
  /** Built-in abilities: read files, search files, write files, run shell commands. */
  capabilities: Capability[];
  /** Globs the agent may write to. Required with `write`. */
  writePaths: string[];
  /** Shell command patterns the agent may run. Required with `shell`. */
  shellAllow: string[];
  /** Shell command patterns the agent must never run. */
  shellDeny: string[];
  /** The system prompt. */
  prompt: string;
}
const SCALAR_KEYS = ['name', 'description', 'welcome', 'mcp_server', 'mcp_command'] as const;
const REQUIRED_SCALARS = ['name', 'description', 'welcome'] as const;
const LIST_KEYS = ['tools', 'capabilities', 'write_paths', 'shell_allow', 'shell_deny'] as const;
type ListKey = (typeof LIST_KEYS)[number];
const NAME = /^[a-z][a-z0-9-]*$/;
const TOOL = /^[a-z][a-z0-9_]*$/;
/** Characters that let one allowed shell command chain into another. */
const SHELL_META = /[;&|`$<>\n\\]/;
export function parseAgentSpec(source: string): AgentSpec {
  const text = source.replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!match) throw new Error('AGENT.md must start with a --- front matter block');
  const front = match[1] as string;
  const body = match[2] as string;
  const scalars: Record<string, string> = {};
  const lists: Record<ListKey, string[]> = { tools: [], capabilities: [], write_paths: [], shell_allow: [], shell_deny: [] };
  let current: ListKey | undefined;
  for (const line of front.split('\n')) {
    const item = /^\s+-\s+(.+?)\s*$/.exec(line);
    if (current && item) {
      lists[current].push(item[1] as string);
      continue;
    }
    const kv = /^([a-z_]+):\s*(.*)$/.exec(line);
    if (!kv) throw new Error(`Unreadable front matter line: ${line}`);
    const key = kv[1] as string;
    if ((LIST_KEYS as readonly string[]).includes(key)) {
      current = key as ListKey;
      continue;
    }
    current = undefined;
    if (!(SCALAR_KEYS as readonly string[]).includes(key)) throw new Error(`Unknown front matter key: ${key}`);
    scalars[key] = (kv[2] as string).trim();
  }
  for (const key of REQUIRED_SCALARS) if (!scalars[key]) throw new Error(`Front matter is missing "${key}"`);
  const name = scalars.name as string;
  if (!NAME.test(name)) throw new Error(`Agent name must be kebab-case: ${name}`);

  // MCP reach: server, launcher and tools go together.
  const hasMcp = Boolean(scalars.mcp_server || scalars.mcp_command || lists.tools.length > 0);
  if (hasMcp) {
    if (!scalars.mcp_server) throw new Error('Front matter is missing "mcp_server"');
    if (!scalars.mcp_command) throw new Error('Front matter is missing "mcp_command"');
    if (lists.tools.length === 0) throw new Error('Front matter needs at least one tool');
  }
  for (const t of lists.tools) if (!TOOL.test(t)) throw new Error(`Tool names must be snake_case, without a prefix: ${t}`);

  // Built-in reach: every ability is named, and write and shell are limited.
  for (const c of lists.capabilities) {
    if (!(CAPABILITIES as readonly string[]).includes(c)) throw new Error(`Unknown capability: ${c}. Use ${CAPABILITIES.join(', ')}`);
  }
  const capabilities = lists.capabilities as Capability[];
  if (!hasMcp && capabilities.length === 0) throw new Error('An agent needs MCP tools or at least one capability');
  if (capabilities.includes('write')) {
    if (lists.write_paths.length === 0) throw new Error('capability "write" needs write_paths (the globs the agent may write to)');
    for (const p of lists.write_paths) {
      if (/^\*+$/.test(p) || p.startsWith('/') || p.split('/').includes('..')) throw new Error(`write_paths entry is too broad or leaves the project: ${p}`);
    }
  } else if (lists.write_paths.length > 0) {
    throw new Error('write_paths needs capability "write"');
  }
  if (capabilities.includes('shell')) {
    if (lists.shell_allow.length === 0) throw new Error('capability "shell" needs shell_allow (the commands the agent may run)');
    for (const c of lists.shell_allow) if (SHELL_META.test(c)) throw new Error(`shell_allow entry contains a shell metacharacter: ${c}`);
  } else if (lists.shell_allow.length > 0 || lists.shell_deny.length > 0) {
    throw new Error('shell_allow and shell_deny need capability "shell"');
  }

  return {
    name,
    description: scalars.description as string,
    welcome: scalars.welcome as string,
    ...(hasMcp ? { mcpServer: scalars.mcp_server as string, mcpCommand: scalars.mcp_command as string } : {}),
    tools: lists.tools,
    capabilities,
    writePaths: lists.write_paths,
    shellAllow: lists.shell_allow,
    shellDeny: lists.shell_deny,
    prompt: body.replace(/\n$/, ''),
  };
}
/** The inverse of parseAgentSpec. */
export function formatAgentSpec(spec: AgentSpec): string {
  const list = (key: string, items: string[]) => (items.length > 0 ? `${key}:\n${items.map((t) => `  - ${t}`).join('\n')}\n` : '');
  return `---
name: ${spec.name}
description: ${spec.description}
welcome: ${spec.welcome}
${spec.mcpServer ? `mcp_server: ${spec.mcpServer}\n` : ''}${spec.mcpCommand ? `mcp_command: ${spec.mcpCommand}\n` : ''}${list('tools', spec.tools)}${list('capabilities', spec.capabilities)}${list('write_paths', spec.writePaths)}${list('shell_allow', spec.shellAllow)}${list('shell_deny', spec.shellDeny)}---
${spec.prompt}
`;
}
