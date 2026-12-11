import { McpServer, type ServerNotifier } from "@modelcontextprotocol/server";
import type { Identity } from "./identity";
import type { MemberDirectory } from "./members";
import { registerSummarizeNotes } from "./prompts/summarize-notes";
import { registerNoteResources } from "./resources/note-resources";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerListNotes } from "./tools/list-notes";

// Called by createMcpHandler on EVERY request. It builds a brand-new server so
// nothing about one request can leak into another. The notes live in KV, which
// is passed in, never in a variable that outlives the request. So is the
// identity of the caller, verified before this runs: the tools use it to scope
// every key and to check the role.
export function createServer(
  notes: KVNamespace,
  members: MemberDirectory,
  notify: () => ServerNotifier,
  identity: Identity,
): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "1.0.0",
  });

  registerListNotes(server, notes, identity);
  registerGetNote(server, notes, identity);
  registerCreateNote(server, notes, identity, notify);
  registerDeleteNote(server, notes, identity, notify);
  registerListCompanyMembers(server, members, identity);
  registerNoteResources(server, notes, identity);
  registerSummarizeNotes(server);

  return server;
}
