# Bad tool vs good tools

`src/bad-tool.ts` has one deliberately bad tool, `doStuff`. It is never registered. `src/server.ts` has the four tools the server really uses. This page compares them.

| | Bad: `doStuff` | Good: `list_notes`, `get_note`, `create_note`, `delete_note` |
| --- | --- | --- |
| **Name** | Says nothing about notes. claude.ai finds tools by searching for the user's words, so a request like "save a note" may never surface it. | Each name has the word users say ("note") and the action, so search finds it and the model can tell them apart. |
| **Description** | None. The model must guess what the tool does and when to call it. | Says what the tool does and when to use it ("when the user asks you to note, record, save or remember something"), and matches what the code really does. |
| **Granularity** | One tool with an `action` string does four jobs. The model has to invent the right action word and data shape. | One tool per job. Each has its own small schema, and the model picks by name. |
| **Input schema** | `action: string`, `data: any`. Nothing is required or limited, so bad calls reach the code. | Required fields, lengths (title 1 to 100, body 1 to 2,000), a UUID format for ids and `limit` 1 to 50. A bad call fails at the schema with a clear message. |
| **Output** | The text "ok". The model learns nothing, and no app can use the result. | A short text summary plus `structuredContent` that matches an `outputSchema`. |
| **Annotations** | None, so a host must treat it as dangerous and ask before every call, even a read. | `readOnlyHint` on the reads, so they can run without a prompt. `destructiveHint` on `delete_note`, so the host asks the user first. |
| **Errors** | `throw new Error("error")`: an opaque failure the model can't recover from. | `isError: true` with a message that says what went wrong and what to do ("No note has the id …, list the notes to see the ids that exist"). |

**Why the good version gets called correctly more often:** the model only sees a tool's name, description and schema when it decides what to call. The good tools put the user's own words in the name and the first line, tell the model when to use each one, and give it a narrow schema that rejects wrong arguments with a message it can fix. The bad tool gives the model nothing to match on, and leaves every detail to guesswork.
