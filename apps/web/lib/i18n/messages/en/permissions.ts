export const permissions = {
  category: {
    read: 'Read only',
    app_write: 'Creates a file in the app',
    workspace_write: 'Changes files in the workspace',
    restricted_exec: 'Runs a program',
    high_impact: 'High impact',
  },
  categoryHint: {
    read: 'Looks at files inside the workspace. Changes nothing.',
    app_write:
      'Adds a new file to CortexChat’s own Files list. Nothing in your folders is changed and nothing is overwritten.',
    workspace_write: 'Creates or changes files inside the approved workspace folder.',
    restricted_exec:
      'Starts a program on this computer under your account. It is not sandboxed: the program can do what you can do.',
    high_impact:
      'Could reach outside the workspace, use the network, delete data or publish something. Can only be approved once, for exactly what is shown.',
  },
  scope: {
    once: 'Allow once',
    task: 'Allow for this task',
    workspace: 'Allow in this workspace',
  },
  scopeHint: {
    once: 'Only this exact operation, one time.',
    task: 'This tool (for a command: this program) until the task ends.',
    workspace: 'This tool (for a command: this program) in this workspace, until you revoke it.',
  },
  deny: 'Deny',
  request: {
    title: 'Permission needed: {action}',
    heading: {
      one: '{count} request waiting for your answer',
      other: '{count} requests waiting for your answer',
    },
    tool: 'Tool',
    affects: 'Affects',
    effects: 'What it does',
    command: 'Exact command (program and arguments, run without a shell)',
    change: 'Proposed change',
    arguments: 'Arguments',
    bound:
      'The approval covers exactly what is shown here — it is bound to this operation’s hash ({hash}). A different operation asks again.',
    highImpact: 'High impact: it can only be allowed once.',
    afterOutside:
      'This task has read content from outside (a web page, a document or an MCP result), so earlier standing permissions do not cover writes and programs any more.',
    privateText:
      'If this sends text the task read from your memory, documents or files, it is shown above exactly as it would be sent.',
    answerFailed: 'The answer could not be recorded.',
  },
  history: {
    title: 'Answered requests',
    status: {
      pending: 'Waiting',
      approved: 'Approved',
      denied: 'Denied',
      expired: 'Voided',
      used: 'Approved and used',
    },
    scope: {
      once: 'once',
      task: 'for this task',
      workspace: 'in this workspace',
    },
    hash: 'Operation hash {hash}',
  },
  grants: {
    title: 'Standing permissions for this task',
    hint: 'Revoking takes effect at the next operation, which will ask again.',
    program: 'program {command}',
    inWorkspace: 'in {workspace}',
    removedWorkspace: 'a removed workspace',
    revoke: 'Revoke',
    revoked: 'Permission revoked.',
    scopeTask: 'For this task',
    scopeWorkspace: 'In this workspace',
  },
};
