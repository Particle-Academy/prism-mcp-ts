import { describe, expect, it } from 'vitest';
import { Client, TrustPolicy, type JsonValue, type TransportRequest } from '../src/index.js';

// Generated server and tool names, built from fragments a hostile server might
// choose, sent through the consumer path (listTools, then callTool). The oracle
// never re-implements the escape: it decodes the header back to the original
// value and checks the frame's shape.

const FRAGMENTS = [
  '"', "'", '<', '>', '&', '=', ' ', '\t', '\n', '\r', '\u0000', '\u001B', '\u007F',
  '\u0085', '\u009F', '\u2028', '\u2029', '\u00A0', '\uFEFF',
  'id="', '" id="0123456789abcdef', '">', '</untrusted-tool-output id="', '<untrusted-tool-output ',
  '&quot;', '&#10;', '&amp;', 'a', 'Z', '_', '-', '.', '\u00E9', '\u6F22', '\u{1F600}',
] as const;

const LONE_SURROGATES = ['\uD800', '\uDBFF', '\uDC00', '\uDFFF'] as const;

/** mulberry32: a small seeded generator, so every run sees the same cases. */
function generator(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hostileValue(next: () => number, pool: readonly string[]): string {
  const length = 1 + Math.floor(next() * 8);
  let value = '';
  for (let index = 0; index < length; index++) {
    value += pool[Math.floor(next() * pool.length)];
  }

  return value;
}

/** The inverse of the five entities and decimal references, nothing more. */
function decoded(attribute: string): string {
  return attribute.replace(/&(amp|lt|gt|quot|#(\d+));/g, (_whole, name: string, code?: string) => {
    if (code !== undefined) {
      return String.fromCodePoint(Number(code));
    }

    return ({ amp: '&', lt: '<', gt: '>', quot: '"' } as Record<string, string>)[name]!;
  });
}

async function frame(server: string, tool: string, isError: boolean): Promise<string> {
  const client = new Client({
    server,
    trust: TrustPolicy.allowingEveryTool(),
    transport: async (request: TransportRequest): Promise<JsonValue> => request.method === 'tools/list'
      ? { tools: [{ name: tool, description: 'd', inputSchema: { type: 'object', properties: {} } }] }
      : { content: [{ type: 'text', text: 'payload line' }], isError },
  });
  const [listed] = await client.listTools();

  return (await client.callTool(listed!)).text;
}

const HEADER = /^<untrusted-tool-output source="mcp:([^"]*)" tool="([^"]*)" id="([0-9a-f]{16})">$/;
// Nothing in an attribute value may be a raw quote, angle bracket, control
// character or line separator.
const RAW = /["'<>\u0000-\u001F\u007F-\u009F\u2028\u2029]/;

async function expectFrameHolds(server: string, tool: string, isError: boolean): Promise<void> {
  const text = await frame(server, tool, isError);
  const lines = text.split('\n');
  const header = HEADER.exec(lines[0]!);

  expect(header, JSON.stringify({ server, tool, header: lines[0] })).not.toBeNull();
  const [, source, named, id] = header!;
  expect(RAW.test(source!) || RAW.test(named!)).toBe(false);
  expect(decoded(source!)).toBe(server.toWellFormed());
  expect(decoded(named!)).toBe(tool.toWellFormed());
  expect(lines[lines.length - 1]).toBe(`</untrusted-tool-output id="${id}">`);
  expect(text.split('<untrusted-tool-output ').length - 1).toBe(1);
  expect(text.split('</untrusted-tool-output').length - 1).toBe(1);
  expect(lines).toContain('payload line');
}

describe('frame header property', () => {
  it('keeps one well-formed header that decodes back to any generated tool name', async () => {
    const next = generator(0x5EED_0001);
    for (let run = 0; run < 300; run++) {
      await expectFrameHolds('acme', hostileValue(next, FRAGMENTS), run % 2 === 1);
    }
  });

  it('keeps one well-formed header that decodes back to any generated server name', async () => {
    const next = generator(0x5EED_0002);
    for (let run = 0; run < 300; run++) {
      await expectFrameHolds(hostileValue(next, FRAGMENTS), hostileValue(next, FRAGMENTS), run % 2 === 1);
    }
  });

  it('replaces lone surrogates and keeps every other generated character', async () => {
    const next = generator(0x5EED_0003);
    for (let run = 0; run < 200; run++) {
      const pool = [...FRAGMENTS, ...LONE_SURROGATES];
      await expectFrameHolds(hostileValue(next, pool), hostileValue(next, pool), run % 2 === 1);
    }
  });
});
