import { McpServer, type ServerNotifier } from "@modelcontextprotocol/server";
import { registerSummarizeNotes } from "./prompts/summarize-notes";
import { registerNoteResources } from "./resources/note-resources";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListNotes } from "./tools/list-notes";

// Called by createMcpHandler on EVERY request. It builds a brand-new server so
// nothing about one request can leak into another. The notes live in KV, which
// is passed in, never in a variable that outlives the request.
export function createServer(notes: KVNamespace, notify: () => ServerNotifier): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-03",
    version: "1.0.0",
  });

  registerListNotes(server, notes);
  registerGetNote(server, notes);
  registerCreateNote(server, notes, notify);
  registerDeleteNote(server, notes, notify);
  registerNoteResources(server, notes);
  registerSummarizeNotes(server);

  return server;
}
