# Prism MCP for TypeScript

Consuming MCP servers as Prism tools, across an explicit trust boundary. The
TypeScript port of
[`particle-academy/prism-mcp`](https://github.com/Particle-Academy/prism-mcp).

Zero runtime dependencies. Node 22+.

```
npm install @particle-academy/prism-mcp
```

## Usage

You supply the transport — a function from a request to a JSON result — and the
package supplies the trust boundary around it:

```ts
import { Client, TrustPolicy } from '@particle-academy/prism-mcp';

const client = new Client({
  server: 'tickets',
  transport: myTransport,
  trust: TrustPolicy.allowing(['search_tickets', 'read_ticket']),
});

const tools = await client.listTools();

const result = await client.callTool(tools[0], { query: 'open bugs' });

result.text;
result.isError;
```

Your transport must not follow redirects. A redirect can send your headers and the
tool's arguments to an address the server chose. With `fetch`, set
`redirect: 'manual'` and throw when the answer is a redirect.

Your transport also has to limit the size of an answer and the time it may take.
`maxBytes` counts only what the transport has already read, and it does not apply to
error text.

Give back the `result` of the answer. When the answer holds a JSON-RPC `error`, throw:
handed back as it is, it comes out as a success with no text. What your transport, gate
or filter throws passes through `callTool()` unchanged. Do not put the server's words in
it, or do not give it to a model.

A refusal throws `McpError`, whose `code` names which rule stopped it. The code is not
in the message.

## An MCP server is not trusted input

A server describes its own tools, and those descriptions reach your model. That
makes a server a party that can rewrite what your agent believes it is calling,
so nothing here trusts it by default:

| | |
|---|---|
| **Undeclared is not permissive.** | `TrustPolicy.undeclared()` and `allowing([])` both raise `server_not_trusted` before discovery sends a request, with distinct missing and empty allowlist messages. Use `allowingEveryTool()` explicitly to accept every tool, including an empty server. |
| **A tool can be pinned to its definition.** | `allowing(tools, pins)` takes a digest per tool. `ToolDefinition.digest()` covers the name, title, description and input schema, with keys sorted recursively so a server reordering its JSON does not read as a rewritten tool. A server that swaps a description after you approved it fails the pin instead of quietly changing what the model was told. A pin that is undefined, null, empty or not text, as an unset environment value leaves it, is refused with `server_not_configured` when the policy is built, and so are pins that are not a plain object. Spaces, tabs and line breaks alone count as empty. A pin applies only to a tool with exactly that name, upper and lower case included. A pin whose name matches no trusted tool is not reported, so check the spelling. With `allowingEveryTool()`, a server can offer the same tool under another name, and the pin does not cover that one. Trust and pins are checked in `listTools()`, when the tool list is taken, not again in `callTool()`, which asks the gate and sends the definition you give it. Annotations are deliberately **not** pinned: the spec already tells clients to distrust them, and a server claiming `readOnlyHint: true` can delete your files anyway. |
| **An oversized result is refused, not truncated.** | `ResultGuard` throws `result_too_large` past its cap (262,144 UTF-8 bytes by default). Truncating would hand the model a partial result it reasons about as though it were complete. Set `maxBytes` explicitly for a smaller bound; `0` disables it. The limit counts the text before it is escaped, so the model can read more than the limit: 262,144 times `&` arrives as 1,311,189 bytes with its frame, when the server and the tool name have one letter each. The cap is also the only bound on how many tokens a remote party can spend on your behalf. |
| **A result is framed as untrusted data.** | On by default. The result is wrapped in a tag naming the server and tool, carrying **a random id per result** — a fixed marker is forgeable, since a server that knows the closing tag can emit one and have the rest of its output read as though it came from outside the wrapper. The server and tool names in the tag are escaped with the same rule as the PHP and Python packages, so a server-chosen name cannot add an attribute or break the tag onto another line. The server's text inside the tag is escaped too: `&`, `<` and `>` become entities, and carriage return, NUL and the other control characters except tab and line feed, U+007F-U+009F, U+2028, U+2029 and the bidirectional controls become numeric references; tab and line feed are kept, and a lone surrogate becomes U+FFFD. Error text (`isError`) is framed with at most 2048 UTF-8 bytes of it, cut on a whole character and followed by `[truncated]`. Your `filter` gets the whole error text first, and what it returns is cut; only your transport bounds how long the text is that the filter gets. |
| **A gate can refuse a specific call.** | `gate` sees the server, the tool and the actual arguments, and may refuse per call — which is where authorization belongs, since only the host knows who is asking. |

**What is not in the tag.** The tag covers what a tool call returns. A tool's name,
title, description and input schema come from `listTools()` as the server wrote
them, neither framed nor escaped, and so do the names and reasons in
`client.excluded()`. Trust and pins are the protection for what reaches your model
as a tool. Frame the rest yourself before you give it to a model.

Trusting every tool a server offers is possible and is spelled out as such.
It is not reachable by leaving a field unset.

## Discovery diagnostics

An explicit allowlist naming tools the server did not offer produces a native
Node warning with code `MCP_TRUSTED_TOOLS_NOT_OFFERED`. To route the diagnostic
through your application, pass `onDiagnostic` in `ClientOptions`:

```ts
const client = new Client({
  server: 'tickets', transport: myTransport,
  trust: TrustPolicy.allowing(['search_tickets']),
  onDiagnostic: async (event) => {
    // event.code === 'trusted_tools_not_offered'
    // event.server and event.toolNames contain only application-configured names.
    await reportMissingTools(event);
  },
});
```

The event and its `toolNames` list are frozen. Supplying a callback replaces
the native warning. Its completion is awaited; a throw or rejected promise
propagates from `listTools()` and no tools are returned. Wildcard trust has
no configured tool names to report.

A tool with invalid `x-mcp-header` annotations raises
`mirrored_parameter_refused` when your allowlist explicitly names it. Under
wildcard trust it is excluded; `client.excluded()` returns a frozen, detached
snapshot of tool names and reasons, cleared on each discovery. Treat exclusion
reasons as untrusted server data. A model's argument reaches its `Mcp-Param-*`
header only when it has the declared type (`string`, `integer` or `boolean`);
a null, array or object argument sends no header, and any other value of another
type is refused with `mirrored_parameter_refused` and the call is not sent. A
value that is not plain printable ASCII, has a leading or trailing space, or
starts with `=?` is sent as `=?base64?<base64 of its UTF-8>?=`. An integer is
sent only within 2^53-1, so a value is never sent changed.

## Results

Text parts are joined in order. Nontext or malformed object parts have an
explicit marker such as `[image content omitted: this release passes text
through only]`; their data or stray `text` fields are not forwarded. Missing
or nonstring type labels are labelled `unknown`. Filtering and framing also apply to
error results. What the filter returns for error text is capped at 2048 UTF-8
bytes and marked `[truncated]` rather than refused, also with
`frameProvenance: false`. An `McpError` from `callTool()` carries fixed text and
numbers in its message. The code is on `McpError.code`, and the server and tool are on
`McpError.server` and `McpError.tool`; a `protocol_failure` sets neither of the two.

Only an absent `isError` or literal `false` reports success. Every other present
value, including `null`, `0`, an empty string or a container, reports failure
through `result.isError`. A reported tool failure remains a guarded result;
transport failures raise separately.

## Protocol versions

`LATEST_PROTOCOL_VERSION` is `2026-07-28`. `KNOWN_PROTOCOL_VERSIONS` lists what
this port recognises, and `isStatelessProtocol()` answers whether a given
version requires session state — asked as a function because the answer is a
property of the protocol, not of your configuration.

## Parity

The refusal codes, the digest the pins compare, and the undeclared-vs-empty
distinction are pinned against the PHP reference and the Python port by
prism-parity's mcp corpus — all thirteen rows agree. Getting there moved the
reference, which had treated an empty tool map and an absent tool description as
the same thing; every pin minted before that agreement is invalidated by it.
