# Changelog

## Unreleased

- Frame header values now follow one rule, byte for byte the same as
  prism-mcp (PHP) and prism-mcp-py: `&`, `<`, `>`, `"` and `'` become entities, control and
  line-separator characters become numeric references, and a lone surrogate
  becomes U+FFFD. Bidirectional controls (U+061C, U+200E, U+200F,
  U+202A-U+202E, U+2066-U+2069) become numeric references too. Ordinary tool
  and server names produce the same header as before.
- **Behavior change:** the server's text in the result frame body is escaped.
  `&`, `<` and `>` become `&amp;`, `&lt;` and `&gt;`; carriage return, NUL and
  every other control character except tab and line feed, U+007F-U+009F,
  U+2028, U+2029 and the bidirectional controls become numeric references.
  Tab and line feed are kept, so multi-line text stays multi-line, and quotes
  are kept. A lone surrogate becomes U+FFFD in the body as in the header,
  before error text is capped. A consumer filter receives the server's text
  unescaped, and what it returns is made well-formed and escaped. The rule is
  the same in prism-mcp (PHP) and prism-mcp-py.
- A failure during `callTool()` carries fixed text, the code and numbers in its
  message: `tool_denied`, `result_too_large` and `mirrored_parameter_refused`
  name no server, tool or header. `McpError` has `server` and `tool` for the
  application's own logs.
- Error text from a tool call (`isError`) is framed with at most 2048 UTF-8
  bytes of it, cut on a whole character and followed by `[truncated]` when
  longer, counted after the text is made well-formed and before it is escaped.
  `errorText()` applies the rule, and
  `ResultGuard.guard()` takes `{ isError: true }` for error text. An error
  result over the result limit is framed under this rule; a successful result
  over the limit is refused with `result_too_large`.
- A mirrored argument reaches its `Mcp-Param-*` header only when it has the
  declared type (`string`, `integer` or `boolean`); otherwise the call is
  refused with `mirrored_parameter_refused`. A value that is not plain printable
  ASCII, has a leading or trailing space, or starts with `=?` is sent as
  `=?base64?<base64 of its UTF-8>?=`, byte for byte as prism-mcp (PHP) and
  prism-mcp-py send it. An array or object argument sends no header.
- A mirrored integer parameter accepts a whole number within 2^53-1 and sends
  its integer text (`-0` is sent as `0`). Fractions, NaN, infinities and larger
  numbers are refused, so a value is never sent changed.

## 0.4.0

- **Breaking:** an explicit empty trust allowlist now raises before discovery,
  with a message distinct from missing trust. Wildcard empty-server discovery
  remains valid.
- Report missing explicitly configured tools through optional async
  `onDiagnostic`, or a native Node warning by default. Diagnostics contain only
  configured names; callback failures propagate without offering tools.
- **Behavior change:** increase the default result limit from 65,536 to 262,144
  UTF-8 bytes, matching PHP. Explicit limits and disabled limits retain their
  meaning; oversized success and error results are refused.
- **Breaking:** replace silently dropped nontext content with ordered omission
  markers. Forward text only from parts labelled `type: 'text'`.
- **Breaking:** invalid mirrored annotations on explicitly trusted tools raise;
  wildcard exclusions remain inspectable through `excluded()`.
- **Breaking:** only absent or literal `false` `isError` values report success.
  All other present values, including `null`, report guarded tool failure.
- No HTTP transport, cache or mirrored header value encoding change.
