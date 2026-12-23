import { describe, expect, it } from 'vitest';
import { Client, McpError, TrustPolicy, type JsonObject } from '../src/index.js';

// A mirrored argument with the name of something every JavaScript object has. When
// the model does not give it, the call goes out without the header; when it does, the
// header holds what it gave. The schema and the arguments are read from JSON text, as
// they arrive, and the tests look only at the requests the server was sent.

const NAMES = ['constructor', 'toString', 'valueOf', '__proto__', 'hasOwnProperty'];
const mirrored = (key: string): string => `{"type":"object","properties":{${JSON.stringify(key)}:{"type":"string","x-mcp-header":"Region"}}}`;

/** The headers of each tools/call the server got, or the code of the refusal. */
async function call(schema: string, args: string): Promise<unknown> {
  const calls: unknown[] = [];
  const client = new Client({
    server: 'docs',
    trust: TrustPolicy.allowing(['search']),
    transport: async (request) => {
      if (request.method === 'tools/list') return { tools: [{ name: 'search', inputSchema: JSON.parse(schema) }] };

      calls.push(request.headers);

      return { content: [{ type: 'text', text: 'one' }] };
    },
  });

  try {
    await client.callTool((await client.listTools())[0]!, JSON.parse(args) as JsonObject);
  } catch (error) {
    if (!(error instanceof McpError)) throw error;

    return error.code;
  }

  return calls;
}

describe('a mirrored argument named like something every object has', () => {
  it.each(NAMES)('sends no header when it is not given: %s', async (name) => {
    expect(await call(mirrored(name), '{}')).toEqual([{}]);
  });

  it.each(NAMES)('sends what the model gave: %s', async (name) => {
    expect(await call(mirrored(name), `{${JSON.stringify(name)}:"eu"}`)).toEqual([{ 'Mcp-Param-Region': 'eu' }]);
  });

  it.each(NAMES)('sends no header when it is not given inside an object: %s', async (name) => {
    expect(await call(`{"type":"object","properties":{"where":${mirrored(name)}}}`, '{"where":{"query":"x"}}')).toEqual([{}]);
  });

  it.each(NAMES)('sends what the model gave inside an object: %s', async (name) => {
    expect(await call(`{"type":"object","properties":{"where":${mirrored(name)}}}`, `{"where":{${JSON.stringify(name)}:"eu"}}`))
      .toEqual([{ 'Mcp-Param-Region': 'eu' }]);
  });

  it.each(NAMES)('sends no header when the object that holds a constructor is not given: %s', async (name) => {
    expect(await call(`{"type":"object","properties":{${JSON.stringify(name)}:${mirrored('constructor')}}}`, '{}')).toEqual([{}]);
  });
});
