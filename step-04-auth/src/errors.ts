// Errors the model can act on. A tool error is an ordinary result with
// isError: true, so the model reads it, and the message has to say what to try
// next. Throwing would give the model nothing but a generic failure.

export function noteNotFound(id: string) {
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text:
          `No note has the id ${id}. Call list_notes to see the ids that exist. ` +
          `If the note was created in the last minute, it may not be visible yet: wait a moment and try again.`,
      },
    ],
  };
}

// A 403 in tool form: the caller is signed in, but their role does not allow
// this tool. The message names the role they have and what to do, so the model
// can explain it to the person instead of retrying.
export function forbiddenForRole(tool: string, needed: "admin", actual: string) {
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text:
          `Forbidden (403): ${tool} needs the ${needed} role in your company, and your role is ${actual}. ` +
          `Nothing was returned. Ask an admin of your company to do this, or to change your role.`,
      },
    ],
  };
}
