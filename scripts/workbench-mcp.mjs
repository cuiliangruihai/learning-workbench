import { readFileSync } from 'node:fs';
import { tools } from '../server/practice/agent-tools.mjs';

const port = Number(process.env.WORKBENCH_PORT || 5188);
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error('WORKBENCH_PORT 须为 1024–65535 的整数。');
const origin = 'http://127.0.0.1:' + port;

const READ_ONLY_TOOLS = new Set([
  'list_questions',
  'get_question',
  'get_illustration',
  'get_study_context',
  'list_proposals',
]);
const DESTRUCTIVE_TOOLS = new Set(['set_illustration']);

async function call(name, input) {
  if (!Object.hasOwn(tools, name))
    throw new Error('未知工具，请使用 --list 查看可用工具。');
  const { inputSchema, outputSchema } = tools[name];
  const args = inputSchema.parse(input);
  if (
    (args.source ?? args.target?.source) === 'vault' &&
    process.env.WORKBENCH_AGENT_VAULT !== '1'
  )
    throw new Error(
      '默认只开放模拟库。如需使用真实题库，请由学习者为 MCP 进程设置 WORKBENCH_AGENT_VAULT=1。',
    );
  const response = await fetch(origin + '/api/practice/agent/' + name, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  }).catch(() => {
    throw new Error(
      '无法连接 ' + origin + '，请先在学习工作台运行 npm start 并核对端口。',
    );
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || '请检查工作台版本和端口。');
  const result = outputSchema.safeParse(data);
  if (!result.success)
    throw new Error('工作台返回的数据格式不符，请检查版本和端口。');
  return result.data;
}

async function startMcpServer() {
  const [{ McpServer }, { StdioServerTransport }] = await Promise.all([
    import('@modelcontextprotocol/server'),
    import('@modelcontextprotocol/server/stdio'),
  ]);
  const server = new McpServer({
    name: 'learning-workbench',
    version: '0.2.0',
  });
  for (const [name, tool] of Object.entries(tools)) {
    const readOnly = READ_ONLY_TOOLS.has(name);
    const destructive = DESTRUCTIVE_TOOLS.has(name);
    server.registerTool(
      'workbench_' + name,
      {
        ...tool,
        annotations: {
          readOnlyHint: readOnly,
          destructiveHint: destructive,
          idempotentHint: readOnly,
          openWorldHint: false,
        },
      },
      async (args) => {
        try {
          const data = await call(name, args);
          return {
            content: [{ type: 'text', text: JSON.stringify(data) }],
            structuredContent: data,
          };
        } catch (error) {
          return {
            isError: true,
            content: [{ type: 'text', text: error.message }],
          };
        }
      },
    );
  }
  await server.connect(new StdioServerTransport());
}

// The same contract is available to shell-based agents without an MCP installation.
const [mode, name, json] = process.argv.slice(2);
if (mode === '--list') {
  console.log(
    JSON.stringify(
      Object.fromEntries(
        Object.entries(tools).map(([key, tool]) => [
          key,
          {
            description: tool.description,
            input: tool.inputSchema.toJSONSchema({ io: 'input' }),
          },
        ]),
      ),
    ),
  );
} else if (mode === '--call' || mode === '--example') {
  try {
    if (mode === '--example') {
      const { examples } = await import('./illustration-examples.mjs');
      if (!Object.hasOwn(examples, name))
        throw new Error('示例可选 tangent 或 process。');
      console.log(
        JSON.stringify(await call('set_illustration', examples[name])),
      );
    } else {
      const input = json === '-' ? readFileSync(0, 'utf8') : json || '{}';
      const result = await call(name, JSON.parse(input));
      console.log(JSON.stringify(result));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
} else if (mode) {
  console.error(
    '用法  node scripts/workbench-mcp.mjs [--list | --call 工具名 JSON | --example tangent 或 process]',
  );
  process.exitCode = 1;
} else {
  await startMcpServer();
}
