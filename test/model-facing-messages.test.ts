import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  Client,
  McpError,
  MirroredParameters,
  ResultGuard,
  ToolDefinition,
  TrustPolicy,
  type JsonObject,
  type JsonValue,
  type TransportRequest,
} from '../src/index.js';

// What the model reads when a call fails. A refusal or failure on the call path
// becomes a tool error the model reads, so its text carries fixed wording, the
// code and numbers only. Text a server chose reaches the model only inside the
// escaped frame. These tests enter where a consumer enters and read only what
// comes back.

const SERVER = 'srvmark"<b>\u2028';
const TOOL = 'toolmark"<i>\u2029';

function outsideFrames(text: string): string {
  return text.replace(/<untrusted-tool-output [^\n]*\n[\s\S]*?<\/untrusted-tool-output id="[0-9a-f]{16}">/g, '');
}

function expectNoChosenValueOutsideFrames(text: string): void {
  const outside = outsideFrames(text);
  for (const marker of ['srvmark', 'toolmark', 'argmark']) {
    expect(outside.includes(marker), `[${marker}] reached the model outside a frame: ${text}`).toBe(false);
  }
}

async function failure(call: () => Promise<unknown>): Promise<McpError> {
  try {
    await call();
  } catch (error) {
    expect(error).toBeInstanceOf(McpError);
    return error as McpError;
  }
  throw new Error('the call did not fail');
}

function client(options: { gate?: () => boolean; maxBytes?: number; reply?: JsonValue } = {}): Client {
  return new Client({
    server: SERVER,
    trust: TrustPolicy.allowingEveryTool(),
    ...(options.gate ? { gate: options.gate } : {}),
    ...(options.maxBytes !== undefined ? { guard: new ResultGuard({ maxBytes: options.maxBytes }) } : {}),
    transport: async (request: TransportRequest): Promise<JsonValue> => request.method === 'tools/list'
      ? { tools: [{ name: TOOL, description: 'd', inputSchema: { type: 'object', properties: {} } }] }
      : options.reply ?? { content: [{ type: 'text', text: 'ok' }] },
  });
}

describe('messages a failed call hands the model', () => {
  it('names no tool or server when the gate refuses', async () => {
    const mcp = client({ gate: () => false });
    const [tool] = await mcp.listTools();
    const error = await failure(() => mcp.callTool(tool!));

    expect(error.code).toBe('tool_denied');
    expect(error.server).toBe(SERVER);
    expect(error.tool).toBe(TOOL);
    expectNoChosenValueOutsideFrames(error.message);
  });

  it('names no tool or server when a result is too large', async () => {
    const mcp = client({ maxBytes: 16, reply: { content: [{ type: 'text', text: 'x'.repeat(64) }] } });
    const [tool] = await mcp.listTools();
    const error = await failure(() => mcp.callTool(tool!));

    expect(error.code).toBe('result_too_large');
    expect(error.message).toContain('16-byte cap');
    expectNoChosenValueOutsideFrames(error.message);
  });

  it('names no tool or header when a definition that was never listed is refused at call time', async () => {
    const mcp = client();
    const unlisted = new ToolDefinition(TOOL, 'd', {
      type: 'object',
      properties: { argmark: { type: 'number', 'x-mcp-header': 'argmark-h' } },
    });
    const error = await failure(() => mcp.callTool(unlisted, { argmark: 1 }));

    expect(error.code).toBe('mirrored_parameter_refused');
    expectNoChosenValueOutsideFrames(error.message);
  });

  it('names no tool or argument when a mirrored argument has the wrong type', async () => {
    const mcp = new Client({
      server: SERVER,
      trust: TrustPolicy.allowingEveryTool(),
      transport: async (request: TransportRequest): Promise<JsonValue> => request.method === 'tools/list'
        ? { tools: [{ name: TOOL, description: 'd', inputSchema: { type: 'object', properties: { argmark: { type: 'string', 'x-mcp-header': 'argmark-h' } } } }] }
        : { content: [{ type: 'text', text: 'ok' }] },
    });
    const [tool] = await mcp.listTools();
    const error = await failure(() => mcp.callTool(tool!, { argmark: 42 }));

    expect(error.code).toBe('mirrored_parameter_refused');
    expect(error.message).toContain('not a string');
    expectNoChosenValueOutsideFrames(error.message);
  });
});

/** The server's text in the one frame of a result. */
function frameBody(text: string): string {
  const match = /<untrusted-tool-output [^\n]*\n([\s\S]*)\n\n<\/untrusted-tool-output id="[0-9a-f]{16}">/.exec(text);
  expect(match).not.toBeNull();
  return match![1]!.replace(/^[\s\S]*?\n\n/, '');
}

describe('error text in the frame', () => {
  it.each([
    ['exactly 2048 bytes, kept', 'x'.repeat(2048), 'x'.repeat(2048)],
    ['a character across the boundary is dropped whole', `${'x'.repeat(2047)}\u00E9tail`, `${'x'.repeat(2047)}[truncated]`],
    ['a four-byte character across the boundary is dropped whole', `${'x'.repeat(2046)}\u{1F600}`, `${'x'.repeat(2046)}[truncated]`],
    ['markup counts as written, not as escaped', '&'.repeat(3000), `${'&amp;'.repeat(2048)}[truncated]`],
  ])('caps an error result at 2048 bytes on a character boundary, before any escaping: %s', async (_case, text, body) => {
    const mcp = client({ reply: { content: [{ type: 'text', text }], isError: true } });
    const [tool] = await mcp.listTools();
    const result = await mcp.callTool(tool!);

    expect(result.isError).toBe(true);
    expect(frameBody(result.text).endsWith(body)).toBe(true);
  });

  it('frames an error result just over the result limit', async () => {
    const mcp = client({ maxBytes: 100, reply: { content: [{ type: 'text', text: 'e'.repeat(101) }], isError: true } });
    const [tool] = await mcp.listTools();
    const result = await mcp.callTool(tool!);

    expect(result.isError).toBe(true);
    expect(frameBody(result.text).endsWith('e'.repeat(101))).toBe(true);
  });

  it('still refuses a successful result just over the result limit', async () => {
    const mcp = client({ maxBytes: 100, reply: { content: [{ type: 'text', text: 's'.repeat(101) }] } });
    const [tool] = await mcp.listTools();

    expect((await failure(() => mcp.callTool(tool!))).code).toBe('result_too_large');
  });

  it('leaves a successful result uncapped', async () => {
    const mcp = client({ reply: { content: [{ type: 'text', text: 'y'.repeat(3000) }] } });
    const [tool] = await mcp.listTools();

    expect(frameBody((await mcp.callTool(tool!)).text).endsWith('y'.repeat(3000))).toBe(true);
  });
});

describe('the frame header', () => {
  it('escapes TAB and LF in a server-chosen name, as every other control', async () => {
    const mcp = new Client({
      server: 'ac\tme\n',
      trust: TrustPolicy.allowingEveryTool(),
      transport: async (request: TransportRequest): Promise<JsonValue> => request.method === 'tools/list'
        ? { tools: [{ name: 'a\tb\nc', description: 'd', inputSchema: { type: 'object', properties: {} } }] }
        : { content: [{ type: 'text', text: 'ok' }] },
    });
    const [tool] = await mcp.listTools();
    const header = (await mcp.callTool(tool!)).text.split('\n')[0]!;

    expect(header.startsWith('<untrusted-tool-output source="mcp:ac&#9;me&#10;" tool="a&#9;b&#10;c" id="')).toBe(true);
  });

  it('escapes bidirectional controls in a server-chosen name', async () => {
    const controls = '\u061C\u200E\u200F\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069';
    const mcp = new Client({
      server: 'acme',
      trust: TrustPolicy.allowingEveryTool(),
      transport: async (request: TransportRequest): Promise<JsonValue> => request.method === 'tools/list'
        ? { tools: [{ name: `a${controls}b`, description: 'd', inputSchema: { type: 'object', properties: {} } }] }
        : { content: [{ type: 'text', text: 'ok' }] },
    });
    const [tool] = await mcp.listTools();
    const header = (await mcp.callTool(tool!)).text.split('\n')[0]!;

    expect(header).toContain(' tool="a&#1564;&#8206;&#8207;&#8234;&#8235;&#8236;&#8237;&#8238;&#8294;&#8295;&#8296;&#8297;b" ');
  });
});

interface HeaderOutcome { header?: string | null; refused?: string }
interface HeaderVector extends HeaderOutcome { type: string; value: JsonValue; outcomes?: Record<string, HeaderOutcome> }

const vectors = (JSON.parse(
  readFileSync(new URL('./fixtures/mirrored-header-vectors.json', import.meta.url), 'utf8'),
) as { rows: HeaderVector[] }).rows;

describe('a mirrored argument in a request header', () => {
  it.each(vectors.map((row) => [JSON.stringify(row), row] as const))('matches the shared vector %s', (_name, vector) => {
    // A row beyond 2^53 lists its outcome per language.
    const row = { ...vector, ...(vector.outcomes?.ts ?? {}) };
    const mirrored = MirroredParameters.fromSchema('t', {
      type: 'object',
      properties: { v: { type: row.type, 'x-mcp-header': 'V' } },
    } as JsonObject);
    const args = { v: row.value } as JsonObject;

    if (row.refused !== undefined) {
      expect(() => mirrored.headersFor(args)).toThrowError(expect.objectContaining({ code: row.refused }));
      return;
    }

    const headers = mirrored.headersFor(args);
    expect(row.header === null ? Object.hasOwn(headers, 'Mcp-Param-V') : headers['Mcp-Param-V']).toBe(row.header === null ? false : row.header);
  });
});

describe('a mirrored argument on the wire', () => {
  it.each(vectors.map((row) => [JSON.stringify(row), row] as const))('sends what the shared vector says, or no call at all: %s', async (_name, vector) => {
    // Entered where a consumer's call enters: callTool(), and read off the
    // request the transport was handed.
    const row = { ...vector, ...(vector.outcomes?.ts ?? {}) };
    const sent: TransportRequest[] = [];
    const mcp = new Client({
      server: 'acme',
      trust: TrustPolicy.allowingEveryTool(),
      transport: async (request: TransportRequest): Promise<JsonValue> => {
        sent.push(request);
        return { content: [{ type: 'text', text: 'ok' }] };
      },
    });
    const tool = new ToolDefinition('t', '', {
      type: 'object',
      properties: { v: { type: row.type, 'x-mcp-header': 'V' } },
    } as JsonObject);

    if (row.refused !== undefined) {
      await expect(mcp.callTool(tool, { v: row.value } as JsonObject)).rejects.toThrowError(expect.objectContaining({ code: row.refused }));
      expect(sent.filter((request) => request.method === 'tools/call')).toEqual([]);
      return;
    }

    await mcp.callTool(tool, { v: row.value } as JsonObject);
    const calls = sent.filter((request) => request.method === 'tools/call');
    expect(calls).toHaveLength(1);
    const headers = calls[0]!.headers ?? {};
    if (row.header === null) {
      expect(Object.hasOwn(headers, 'Mcp-Param-V')).toBe(false);
    } else {
      expect(headers['Mcp-Param-V']).toBe(row.header);
    }
  });
});
