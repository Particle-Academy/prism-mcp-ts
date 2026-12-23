# Changelog

## 0.4.1

- **Breaking:** a pin that is undefined, null, empty or not text is refused. Such a pin,
  as an unset environment value leaves it, raises `McpError` with
  `server_not_configured` when the policy is built, before any request. Spaces, tabs
  and line breaks alone count as empty. Before, an undefined pin was dropped and the
  tool was offered unpinned. Pins that are not a plain object, such as a `Map` or a
  class instance, are refused too. Before, a `Map` pinned nothing and a class instance
  worked. Pass a plain object. An unpinned tool named like a method that every object
  has, such as `constructor`, is no longer refused as changed.
- A pin applies only to a tool with exactly that name, upper and lower case included.
  A pin whose name matches no trusted tool is not reported, so check the spelling.
  With `allowingEveryTool()`, a server can offer the same tool under another name,
  and the pin does not cover that one. Trust and pins are checked in `listTools()`,
  not again in `callTool()`, which asks the gate.
- A subclass of `ResultGuard` that overrides `guard()` needs the new fourth argument to
  cut error text. One written for 0.4.0 still compiles and runs, but error text is not
  cut at 2048 bytes. Write
  `guard(server: string, tool: string, result: string, options: { isError?: boolean } = {})`
  and pass `options` on to `super.guard()`. Without that, error text over `maxBytes` is
  refused, as in 0.4.0.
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
  are kept. A lone surrogate becomes U+FFFD in the body as in the header.
  A consumer filter receives the server's text
  unescaped, and what it returns is made well-formed and escaped. The rule is
  the same in prism-mcp (PHP) and prism-mcp-py.
- An `McpError` from `callTool()` carries fixed text and numbers in its
  message: `tool_denied`, `result_too_large` and `mirrored_parameter_refused`
  name no server, tool or header. `McpError` has `server` and `tool` for the
  application's own logs. The code is on `code`, not in the message, and
  `protocol_failure` sets neither `server` nor `tool`.
- Error text from a tool call (`isError`) is framed with at most 2048 UTF-8
  bytes of it, cut on a whole character and followed by `[truncated]` when
  longer. A consumer filter gets the whole error text first, also over the result
  limit; what it returns is made well-formed, then cut, then escaped. Only your
  transport bounds how long the text is that the filter gets. With
  `frameProvenance: false` error text is cut too.
  `errorText()` applies the rule, and
  `ResultGuard.guard()` takes `{ isError: true }` for error text. An error
  result over the result limit is framed under this rule; a successful result
  over the limit is refused with `result_too_large`.
- A mirrored argument reaches its `Mcp-Param-*` header only when it has the
  declared type (`string`, `integer` or `boolean`); otherwise the call is
  refused with `mirrored_parameter_refused`. A value that is not plain printable
  ASCII, has a leading or trailing space, or starts with `=?` is sent as
  `=?base64?<base64 of its UTF-8>?=`, byte for byte as prism-mcp (PHP) and
  prism-mcp-py send it. An array or object argument sends no header, and neither does
  one the call does not give, also when it is named like a method that every object has,
  such as `constructor`. Before, the text of that method was sent.
- A mirrored integer parameter accepts a whole number within 2^53-1 and sends
  its integer text (`-0` is sent as `0`). Fractions, NaN, infinities and larger
  numbers are refused, so a value is never sent changed.
- The limit for a result (`maxBytes`) counts the text before it is escaped, so the
  model can read more than the limit: 262,144 times `&` arrives as 1,311,189 bytes
  with its frame, when the server and the tool name have one letter each. Before, it
  was 262,613.
- README: limiting the size and time of an answer is your transport's work. It gives
  back the `result` of the answer, and throws when the answer holds a JSON-RPC `error`.
  What your transport, gate or filter throws passes through `callTool()` unchanged.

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
