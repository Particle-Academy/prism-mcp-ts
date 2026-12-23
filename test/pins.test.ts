import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  Client,
  McpError,
  ToolDefinition,
  TrustPolicy,
  type JsonValue,
} from '../src/index.js';

// A pin that is undefined, null, empty or not text is refused, and so are pins
// that are not a plain object. A pin applies only to a tool with exactly its name;
// one for another name is not reported. These tests build a policy as an
// application does, ask for the tools, and read only what came back and what the
// server was sent.

const payload = (name: string): Record<string, JsonValue> => ({
  name,
  description: 'Search the docs.',
  inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
});
const DIGEST = ToolDefinition.fromPayload(payload('search')).digest();

/** The digest of the empty text, which no definition has. */
const EMPTY_TEXT = 'sha256:e3b0c44298fc1c149afbf4c8996fb924';

async function ask(build: () => TrustPolicy, name = 'search'): Promise<{ outcome: string; tool?: string; sent: string[] }> {
  const sent: string[] = [];

  try {
    const client = new Client({
      server: 'docs',
      trust: build(),
      transport: async (request) => {
        sent.push(request.method);

        return { tools: [payload(name)] };
      },
    });

    return { outcome: `offered: ${(await client.listTools()).map((tool) => tool.name).join(', ')}`, sent };
  } catch (error) {
    if (!(error instanceof McpError)) throw error;

    return { outcome: error.code, tool: error.tool, sent };
  }
}

// What JavaScript can hand in, whatever the types say.
type Pins = Record<string, string>;
const WAYS: ReadonlyArray<readonly [string, (...pins: [Pins?]) => TrustPolicy]> = [
  ['allowing()', (...pins) => TrustPolicy.allowing(['search', 'constructor', 'toString', '__proto__'], ...pins)],
  ['allowingEveryTool()', (...pins) => TrustPolicy.allowingEveryTool(...pins)],
];

describe.each(WAYS)('pins given to %s', (_way, policy) => {
  it.each([
    ['an unset environment value', undefined],
    ['null', null],
    ['an empty text', ''],
    ['white space', ' \t\r\n\0\v'],
    ['a number', 42],
    ['true', true],
    ['a list', [DIGEST]],
  ])('refuses a pin that is not a digest, before any request: %s', async (_case, pin) => {
    expect(await ask(() => policy({ search: pin } as unknown as Pins)))
      .toEqual({ outcome: 'server_not_configured', tool: 'search', sent: [] });
  });

  it.each([
    ['null', null],
    ['false', false],
    ['a Map', new Map([['search', DIGEST]])],
    ['a list', [DIGEST]],
    ['a text', DIGEST],
    ['an object that inherits its pins', Object.create({ search: DIGEST })],
    ['an object that inherits its pins from one without a prototype', Object.create(Object.assign(Object.create(null), { search: DIGEST }))],
    ['the same, where it also pins a tool named isPrototypeOf', Object.create(Object.assign(Object.create(null), { search: DIGEST, isPrototypeOf: DIGEST }))],
  ])('refuses pins that are not a plain object, before any request: %s', async (_case, pins) => {
    expect(await ask(() => policy(pins as unknown as Pins)))
      .toEqual({ outcome: 'server_not_configured', tool: undefined, sent: [] });
  });

  it.each([
    ['the digest of the definition', { search: DIGEST }],
    ['the same without a prototype', Object.assign(Object.create(null), { search: DIGEST })],
    ['the same from another realm', runInNewContext(`({ search: '${DIGEST}' })`)],
    ['no pins', {}],
    ['undefined, as no argument', undefined],
    ['a pin for another tool', { other: EMPTY_TEXT }],
  ])('offers the tool: %s', async (_case, pins) => {
    expect(await ask(() => policy(pins as Pins | undefined))).toEqual({ outcome: 'offered: search', sent: ['tools/list'] });
  });

  it('offers the tool without a pins argument', async () => {
    expect(await ask(() => policy())).toEqual({ outcome: 'offered: search', sent: ['tools/list'] });
  });

  it('refuses the tool when its pin is the digest of the empty text', async () => {
    expect(await ask(() => policy({ search: EMPTY_TEXT }))).toMatchObject({ outcome: 'tool_definition_changed', sent: ['tools/list'] });
  });

  it.each(['constructor', 'toString'])('offers an unpinned tool named %s', async (name) => {
    expect(await ask(() => policy({ search: DIGEST }), name)).toEqual({ outcome: `offered: ${name}`, sent: ['tools/list'] });
  });

  it.each(['constructor', 'toString'])('holds the pin of a tool named %s', async (name) => {
    const digest = ToolDefinition.fromPayload(payload(name)).digest();

    expect(await ask(() => policy({ [name]: digest }), name)).toEqual({ outcome: `offered: ${name}`, sent: ['tools/list'] });
  });

  it.each(['constructor', 'toString'])('refuses a tool named %s when its pin is another digest', async (name) => {
    expect(await ask(() => policy({ [name]: EMPTY_TEXT }), name)).toMatchObject({ outcome: 'tool_definition_changed', sent: ['tools/list'] });
  });

  it.each([
    // An object literal drops this pin: the object it gives has no key at all.
    ['pinned in an object literal', { '__proto__': EMPTY_TEXT } as unknown, 'tool_definition_changed'],
    ['pinned with another digest', JSON.parse(`{"__proto__":"${EMPTY_TEXT}"}`), 'tool_definition_changed'],
    ['without a pin', {}, 'tool_definition_changed'],
    ['pinned with its digest', JSON.parse(`{"__proto__":"${ToolDefinition.fromPayload(payload('__proto__')).digest()}"}`), 'offered: __proto__'],
  ])('offers a tool named __proto__ only with a pin that holds: %s', async (_case, pins, outcome) => {
    expect(await ask(() => policy(pins as Pins), '__proto__')).toMatchObject({ outcome, sent: ['tools/list'] });
  });

  it('refuses the tool when its pin is unset after the policy was built', async () => {
    const pins: Record<string, string> = { search: DIGEST };
    const built = policy(pins);
    pins['search'] = undefined as unknown as string;

    expect(await ask(() => built)).toEqual({ outcome: 'server_not_configured', tool: 'search', sent: ['tools/list'] });
  });

  it('holds a pin that was added after the policy was built', async () => {
    const pins: Record<string, string> = {};
    const built = policy(pins);
    pins['search'] = EMPTY_TEXT;

    expect((await ask(() => built)).outcome).toBe('tool_definition_changed');
  });
});
