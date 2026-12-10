# A bad tool and a good tool, side by side

The bad version is [src/bad-design/bad-note-tool.ts](src/bad-design/bad-note-tool.ts). It is never registered, so no client ever sees it. The good versions are [list-notes.ts](src/tools/list-notes.ts), [get-note.ts](src/tools/get-note.ts) and [delete-note.ts](src/tools/delete-note.ts).

The model never reads the code. It reads only the name, the description, the schema and the annotations, and later the result. So each row below is something the model can or cannot see.

| What the model sees | Bad: `note` | Good: `delete_note` | Why the good one is called correctly more often |
| --- | --- | --- | --- |
| **Name** | `note` | `delete_note` | Some clients, claude.ai among them, load tools on demand by searching for the user's words. "Delete my note" matches `delete_note`. It does not match `note`. |
| **Description** | None | "Permanently delete one note by its id. This cannot be undone. Use it only when the user clearly asks to delete a specific note. If you only have a title, call list_notes first." | With no description the model guesses from the name. The good one says what it does, what it must not be used for, and where to get the id. |
| **Input** | `action` (any string), `id` (optional), `options` (any) | `id`, required, 12 hex characters | The bad schema accepts `action: "remove"` or `"Delete"` and fails at run time. The good one cannot be called without a valid id, and a wrong one is refused with a message saying what a valid id looks like. |
| **Granularity** | One tool that lists, reads and deletes | Four tools, one job each | A read and a delete share one schema and one set of hints, so no hint can be right for both. |
| **Annotations** | None | `destructiveHint: true`, `idempotentHint: true` | With no hints a host must assume the worst, or none, and cannot show a confirmation only for the delete. |
| **Result** | `"ok"`, even if nothing was deleted | Text plus `structuredContent` with the id and `deleted: true` | The model can tell the delete really happened, and which note it was. |
| **Errors** | Throws `"bad request"` | A result with `isError` that says to call `list_notes` | "bad request" is a dead end. The good message gives the model a next step, so it recovers without asking the user. |

## What this does and does not show

This is a comparison of what the model is given, not a measurement. I have not counted how often each version is called correctly. You will see that for yourself in instruction 7, when you try the real tools in Claude and ChatGPT. Reasoning from what the model can see, the good tools win on three counts:

1. **It finds the right tool.** The name and the first words of the description match what the user says.
2. **It builds a valid call.** The schema narrows what it can send, and the descriptions tell it where an id comes from.
3. **It recovers and stays safe.** Errors say what to do next, and the annotations let the host ask before anything is destroyed.
