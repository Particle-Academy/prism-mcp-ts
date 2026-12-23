import { describe, expect, it } from 'vitest';
import {
  Client,
  ResultGuard,
  TrustPolicy,
  type JsonValue,
  type ResultGuardOptions,
  type TransportRequest,
} from '../src/index.js';

// A consumer filter gets the whole error text of a server, and what it returns is
// cut at 2048 bytes. These tests enter where a consumer's call enters and read only
// what the filter was given and the text that would reach the model.

/** Q, Z and V are nowhere else in what the model gets. */
const KEY = `sk-${'QZV'.repeat(13)}Q`;

const redact = (_server: string, _tool: string, text: string): string => text.replace(/sk-[A-Z]{40}/g, '[removed]');

async function call(text: string, options: ResultGuardOptions = {}, isError = true): Promise<string> {
  const mcp = new Client({
    server: 'acme',
    trust: TrustPolicy.allowing(['search']),
    guard: new ResultGuard(options),
    transport: async (request: TransportRequest): Promise<JsonValue> => request.method === 'tools/list'
      ? { tools: [{ name: 'search', inputSchema: { type: 'object' } }] }
      : { content: [{ type: 'text', text }], isError },
  });
  const [tool] = await mcp.listTools();

  return (await mcp.callTool(tool!)).text;
}

/** The server's text: the whole output, or what stands in its one frame. */
function inside(output: string, framed = true): string {
  if (!framed) return output;

  const open = /<untrusted-tool-output [^\n]* id="([0-9a-f]{16})">\n/.exec(output);
  expect(open).not.toBeNull();
  const end = output.lastIndexOf(`\n\n</untrusted-tool-output id="${open![1]}">`);

  // Four notice lines and a blank line come before the server's text.
  return output.slice(open!.index + open![0].length, end).split('\n').slice(5).join('\n');
}

describe('error text and a filter', () => {
  for (const framed of [true, false]) {
    it.each([
      ['its last byte', 2006, `${'x'.repeat(2006)}[removed]${'y'.repeat(33)}[truncated]`],
      ['its middle', 2026, `${'x'.repeat(2026)}[removed]${'y'.repeat(13)}[truncated]`],
      ['its first byte', 2047, `${'x'.repeat(2047)}[[truncated]`],
    ])(`leaves no part of a removed pattern that crosses the limit at %s (framed ${framed})`, async (_case, start, body) => {
      const output = await call(`${'x'.repeat(start)}${KEY}${'y'.repeat(100)}`, { filter: redact, frameProvenance: framed });

      expect(['sk', 'Q', 'Z', 'V'].filter((part) => output.includes(part))).toEqual([]);
      expect(inside(output, framed)).toBe(body);
    });

    it.each([
      ['short', 'It failed.', 'It failed.'],
      ['exactly the limit', 'x'.repeat(2048), 'x'.repeat(2048)],
      ['one byte more', 'x'.repeat(2049), `${'x'.repeat(2048)}[truncated]`],
      ['a character across the limit', `${'x'.repeat(2047)}\u00E9y`, `${'x'.repeat(2047)}[truncated]`],
    ])(`cuts error text without a filter: %s (framed ${framed})`, async (_case, text, body) => {
      expect(inside(await call(text, { frameProvenance: framed }), framed)).toBe(body);
    });
  }

  it.each([
    ['one-byte characters', 'ab'.repeat(5000), `${'ab'.repeat(1024)}[truncated]`],
    ['two-byte characters', `x${'\u00E9'.repeat(2000)}`, `x${'\u00E9'.repeat(1023)}[truncated]`],
  ])('cuts what a filter made longer: %s', async (_case, answer, body) => {
    expect(inside(await call('short', { filter: () => answer }))).toBe(body);
  });

  it.each([
    ['a limit of 100 bytes', 'x'.repeat(5000), 100],
    ['the default limit', 'x'.repeat(300_000), 262_144],
  ])('gives the filter the whole error text over the result limit: %s', async (_case, text, maxBytes) => {
    const seen: string[] = [];
    const output = await call(text, {
      maxBytes,
      filter: (_server, _tool, given) => {
        seen.push(given);
        return given;
      },
    });

    expect(seen.map((given) => given.length)).toEqual([text.length]);
    expect(seen[0] === text).toBe(true);
    expect(inside(output)).toBe(`${'x'.repeat(2048)}[truncated]`);
  });

  it.each([
    ['its replacement crosses the limit', `${'x'.repeat(2046)}\uD800${'y'.repeat(10)}`, `${'x'.repeat(2046)}[truncated]`],
    ['its replacement ends on the limit', `${'x'.repeat(2045)}\uD800${'y'.repeat(10)}`, `${'x'.repeat(2045)}\uFFFD[truncated]`],
  ])('makes the answer of a filter well-formed before the cut: %s', async (_case, answer, body) => {
    expect(inside(await call('short', { filter: () => answer }))).toBe(body);
  });

  it('does not cut a successful result after the filter', async () => {
    expect(inside(await call(`${'x'.repeat(3000)}${KEY}`, { filter: redact }, false))).toBe(`${'x'.repeat(3000)}[removed]`);
  });

  it('refuses a successful result over the limit before the filter', async () => {
    const seen: string[] = [];
    const filter = (_server: string, _tool: string, given: string): string => {
      seen.push(given);
      return given;
    };

    await expect(call('x'.repeat(101), { maxBytes: 100, filter }, false)).rejects.toMatchObject({ code: 'result_too_large' });
    expect(seen).toEqual([]);
  });
});
