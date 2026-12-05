export const agents = {
  title: 'Tasks',
  intro:
    'A task works towards an objective in steps: it reads files, proposes changes and runs checks inside a folder you approved, and asks before anything that changes files or runs a program. Every step and its real result is recorded.',
  setupLink: 'Workspaces, permissions and tools',
  backToList: 'All tasks',
  loading: 'Loading…',
  loadFailed: 'The tasks could not be loaded.',
  taskLoadFailed: 'This task could not be loaded. It may have been deleted.',
  actionFailed: 'That did not work.',

  kind: {
    agent: 'Agent task',
    research: 'Research',
    deep_research: 'Deep research',
  },

  state: {
    CREATED: 'Queued',
    CLASSIFYING: 'Assessing the request',
    PLANNING: 'Planning',
    WAITING_FOR_PERMISSION: 'Waiting for your permission',
    RUNNING: 'Working',
    VERIFYING: 'Checking the result',
    PAUSED: 'Paused',
    COMPLETED: 'Completed',
    FAILED: 'Failed',
    CANCELLED: 'Cancelled',
    INTERRUPTED: 'Interrupted',
  },
  stateHint: {
    INTERRUPTED:
      'CortexChat stopped while this task was running. Nothing is resumed by itself: look at the timeline, then resume or cancel.',
    INTERRUPTED_unknown: {
      one: 'CortexChat stopped while this task was running. {count} operation was in progress; whether it finished is not known and it will not be repeated. Look at the timeline, then resume or cancel.',
      other:
        'CortexChat stopped while this task was running. {count} operations were in progress; whether they finished is not known and they will not be repeated. Look at the timeline, then resume or cancel.',
    },
    WAITING_FOR_PERMISSION: 'The task does nothing until you answer the request below.',
    PAUSED: 'Paused at a safe point. Resume to continue from where it stopped.',
    CANCELLED:
      'You stopped this task. Steps that had already finished are kept; nothing else will run.',
    FAILED:
      'The task stopped before reaching its objective. The reason is below; the timeline shows each step.',
  },

  recovery: {
    title: 'CortexChat was restarted while tasks were running',
    body: {
      one: '{count} task is marked Interrupted. Nothing was resumed by itself.',
      other: '{count} tasks are marked Interrupted. Nothing was resumed by itself.',
    },
    unknown: {
      one: '{count} operation was in progress at that moment; whether it finished is not known.',
      other:
        '{count} operations were in progress at that moment; whether they finished is not known.',
    },
  },

  env: {
    title: 'On this computer now',
    inference: 'Models',
    localOnly: 'Local only',
    localOnlyHint:
      'Local-only or Private offline mode is on. Hosted models and internet research are switched off.',
    hostedPossible: 'Local first',
    noHosted: 'Local',
    noHostedHint: 'No hosted model is configured. Tasks run only on a model on this computer.',
    hostedPossibleHint:
      'Tasks run on a model on this computer. A hosted model is used only for a task where you allow it and no local model can run it.',
    internet: 'Internet research',
    internetOn: 'Available',
    internetOnHint:
      'Through {service}. Each research task needs internet switched on when it is started. Queries go to {destination}.',
    internetOff: 'Off',
    internetOffNoProvider: 'No search service is configured.',
    internetOffOffline:
      'Local-only or Private offline mode is on. This is a rule of the app, not a firewall.',
    isolation: 'Programs',
    isolationActive: 'Isolated when required: {backend}',
    isolationActiveHint:
      'Programs that must be isolated run in {backend}. Other approved programs run as ordinary processes under your account.',
    isolationNone: 'Not isolated',
    isolationNoneHint:
      'No isolation mechanism is available here. A program that must be isolated is not started at all; other approved programs run as ordinary processes under your account. This is not a sandbox.',
    unknown: 'Status not available',
  },

  create: {
    title: 'New task',
    objective: 'Objective',
    objectivePlaceholder:
      'What should be done? For example: find why the date test fails in this project, fix it and run the tests.',
    profile: 'Profile',
    profileAuto: 'Automatic',
    workspace: 'Workspace',
    workspaceNone: 'None (no file access)',
    readOnly: '{name} (read-only)',
    noMemory: 'No memory',
    noMemoryHint: 'The task neither reads nor writes long-term memory.',
    allowHosted: 'Allow a hosted model',
    allowHostedHint:
      'Only if no model on this computer can run the task. File contents and command output would then be sent to the hosted model, and the task is marked as hosted.',
    hostedOff:
      'Hosted models are switched off (local-only mode), so this task can only run on this computer.',
    start: 'Start task',
    limits: 'Limits: {modelCalls} model calls, {toolCalls} tool calls, {minutes} min.',
    noWorkspace:
      'No folder is approved yet, so a task can calculate and reason but cannot read or change files.',
    approveFolder: 'Approve a workspace folder',
    researchNote:
      'Internet research is started from the chat, with the Research button, so you can see what will be sent before anything leaves this computer.',
    failed: 'The task could not be created.',
  },

  list: {
    heading: 'Your tasks',
    filter: 'Show tasks',
    all: 'All',
    active: 'In progress',
    attention: 'Need you',
    finished: 'Finished',
    empty: 'No tasks yet.',
    emptyFilter: 'No task matches this filter.',
    waiting: {
      one: '{count} request waiting for you',
      other: '{count} requests waiting for you',
    },
    noMemory: 'no memory',
    hosted: 'hosted model allowed',
    internet: 'internet on',
  },

  view: {
    profile: 'Profile',
    model: 'Model',
    modelNone: 'not chosen yet',
    workspace: 'Workspace',
    workspaceNone: 'none',
    workspaceReadOnly: 'read-only',
    memory: 'Memory',
    memoryOff: 'not used',
    memoryOn: 'used',
    conversation: 'Conversation',
    openConversation: 'Open',
    started: 'Started',
    finished: 'Finished',
    error: 'Why it stopped',
    errorDetail: 'Message from CortexChat',
  },

  inference: {
    title: 'Where it runs',
    local: 'Local model',
    localHint: 'The model runs on this computer. Nothing from this task is sent to a hosted model.',
    hosted: 'Hosted model',
    hostedHint:
      'This task uses a hosted model: file contents, tool output and the objective are sent outside this computer.',
    unknown: 'Model not identified',
    unknownHint: 'The model is not in the current model list, so where it runs cannot be shown.',
    hostedAllowed: 'Hosted model allowed for this task',
    hostedNotAllowed: 'Hosted model not allowed for this task',
    internetOn: 'Internet on for this task',
    internetOff: 'Internet off for this task',
    offline: 'Local-only mode is on now: hosted models and internet research are refused.',
  },

  actions: {
    label: 'Task actions',
    pause: 'Pause',
    resume: 'Resume',
    retry: 'Retry from the start',
    cancel: 'Stop and cancel',
    delete: 'Delete task',
    deleteTitle: 'Delete this task?',
    deleteBody:
      'The task, its steps and its record are deleted. Files it changed and commits it made are not touched.',
    cancelTitle: 'Stop and cancel this task?',
    cancelBody:
      'The task stops at the next safe point and cannot be resumed. Pending permission requests are voided. Steps already carried out are not undone.',
    cancelConfirm: 'Stop and cancel',
  },

  outcome: {
    title: 'Result',
    blocker: 'Stopped because: {reason}',
    facts: 'Established by CortexChat from tool results',
    nothing: 'No file was changed and no command was run.',
    fileActions: {
      created: 'Created',
      modified: 'Changed',
      deleted: 'Deleted',
    },
    command: 'ran {command}',
    exit0: 'exit code 0',
    exitN: 'exit code {code}',
    exitNone: 'did not finish',
    commit: 'local commit {hash} on {branch} (not pushed)',
    summary: 'The model’s own closing summary (not verified):',
    researchSummary:
      'Report written by the model from the retrieved sources. Markers that did not match a retrieved source were removed; whether each statement is correct is not verified.',
  },

  verification: {
    title: 'Verification',
    deterministic: 'Checked by CortexChat from the actual results of the tools:',
    model:
      'A second pass by the same model. It is an opinion, not an independent check, and does not decide whether the task is complete:',
    passed: 'Passed',
    failed: 'Failed',
    undetermined: 'Not determined',
  },

  plan: {
    title: 'Plan',
    hint: 'Written by the model before it started. The timeline shows what actually happened.',
    status: {
      pending: 'Not started',
      active: 'In progress',
      done: 'Done',
      skipped: 'Skipped',
      untracked: 'Not tracked',
    },
    counts: '{done} of {total} done',
    untrackedHint: 'Steps are not tracked one by one. The timeline below shows each tool call and its result.',
  },

  usage: {
    title: 'Limits',
    hint: 'Counts against the limits set for this task. The task stops when one is reached.',
    modelCalls: 'Model calls',
    toolCalls: 'Tool calls',
    rounds: 'Rounds',
    time: 'Working time',
    of: '{used} of {max}',
    refused: {
      one: '{count} request refused',
      other: '{count} requests refused',
    },
    malformed: {
      one: '{count} malformed request rejected',
      other: '{count} malformed requests rejected',
    },
  },

  timeline: {
    text: {
      created: 'Task created',
      noPlan: 'Continuing without a plan',
      badPlan: 'The plan was not valid JSON',
      modelFailed: 'The model call failed',
      badReply: 'The reply was not a valid action',
      closing: 'Gave a closing answer',
      nothingToVerify: 'Nothing to verify deterministically',
      sentBack: 'Verification did not pass; sent back to work once',
      memoryFailed: 'Progress could not be saved to memory',
      reviewFailed: 'The supplementary review could not be run',
      plan: { one: 'Plan with {count} step', other: 'Plan with {count} steps' },
      plannedSearches: { one: 'Planned {count} search', other: 'Planned {count} searches' },
      needsApproval: 'Needs approval: {detail}',
      denied: 'Denied by you: {detail}',
      search: 'Search: {detail}',
      read: 'Read: {detail}',
    },
    title: 'Timeline',
    hint: 'Every step with its actual result. Open a step to see the request and what came back.',
    empty: 'Nothing has happened yet.',
    showAll: 'Show state changes',
    hidden: {
      one: '{count} state change hidden',
      other: '{count} state changes hidden',
    },
    status: {
      pending: 'waiting',
      running: 'in progress',
      ok: 'done',
      failed: 'ran and reported failure',
      error: 'could not be carried out',
      denied: 'not allowed',
      cancelled: 'stopped',
      unknown: 'outcome unknown',
    },
    unknownNote: 'Interrupted: it is not known whether this finished. It was not repeated.',
    role: {
      planner: 'planner',
      executor: 'executor',
      verifier: 'checker',
      reviewer: 'reviewer',
      writer: 'writer',
      researcher: 'researcher',
    },
    rolesNote:
      'Planner, executor and reviewer are the same model called in turn, not independent experts.',
    arguments: 'Request (arguments)',
    result: 'Result',
    truncated: '… {count} characters in total; the rest is not shown here.',
    stdout: 'Output',
    stderr: 'Errors',
    noOutput: 'no output',
    exitCode: 'Exit code {code}',
    timedOut: 'Stopped at its time limit',
    ranAs: 'How it ran',
    ranLocal: 'Ordinary process under your account, not isolated. This is not a sandbox.',
    ranIsolated: 'Isolated ({backend}): no network access.',
    ranOther: 'Backend: {backend}',
    change: 'Proposed change',
    showDetail: 'Show details',
    hideDetail: 'Hide details',
  },

  setup: {
    title: 'Workspaces, permissions and tools',
    workspaces: 'Workspaces',
    workspacesIntro:
      'A workspace is one folder you approve. An agent task can reach files only inside it — not above it, not through links leading out of it, and never password, key or .env files. Adding a folder here is your approval.',
    name: 'Name',
    folder: 'Full folder path',
    folderPlaceholder: 'e.g. C:\\Users\\you\\projects\\shop',
    readOnly: 'Read-only',
    readOnlyHint: 'Tasks may read here but never change files or run programs.',
    approve: 'Approve folder',
    noWorkspaces: 'No folder is approved.',
    allowChanges: 'Allow changes',
    makeReadOnly: 'Make read-only',
    withdraw: 'Withdraw approval',
    withdrawTitle: 'Withdraw approval for “{name}”?',
    withdrawBody:
      'Tasks can no longer use this folder, and its standing permissions are removed. The folder and its files are not touched.',
    grants: 'Standing permissions',
    grantsIntro:
      'What you allowed “in this workspace” when a task asked. High-impact operations can never be allowed in advance. Revoking takes effect at the next operation.',
    noGrants: 'None.',
    mcp: 'MCP servers',
    mcpIntro:
      'A Model Context Protocol server is a program on this computer that offers extra tools. Only local servers started as a program (stdio) are supported; remote servers are not. CortexChat never downloads or installs a server: install it yourself, then register the program here. A server runs under your account and is not sandboxed. What it says about its tools is treated as untrusted text, and every use of its tools asks for your permission.',
    mcpName: 'Name',
    mcpProgram: 'Program',
    mcpProgramPlaceholder: 'e.g. node',
    mcpArgs: 'Arguments',
    mcpArgsPlaceholder: 'e.g. "C:\\tools\\server.js"',
    register: 'Register',
    noServers: 'No server is registered.',
    mcpNotApproved: 'Not approved — not started',
    mcpDisabled: 'Disabled',
    mcpRunning: 'Running',
    mcpNotRunning: 'Not running',
    mcpApprove: 'Approve and start',
    mcpApproveTitle: 'Start this program on this computer?',
    mcpApproveBody: 'It runs under your account as an ordinary process, not in a sandbox:',
    mcpEnable: 'Enable',
    mcpDisable: 'Disable',
    mcpRemove: 'Remove',
    mcpError: 'Could not start: {error}',
    mcpTools: {
      one: 'Offers {count} tool: {list}',
      other: 'Offers {count} tools: {list}',
    },
    tools: 'Tools',
    toolsIntro:
      'Everything an agent task can ask for. A request for anything else, or with arguments that do not match, is rejected before it runs. Programs are started directly with a list of arguments, not through a shell, as ordinary processes under your account — this is not a security sandbox; the permission checks are what limits them.',
    tool: 'Tool',
    permission: 'Permission',
    description: 'What it does',
    perCall: 'Decided per call',
    perCallHint:
      'Decided for each call from its arguments: a harmless command and a risky one are not treated the same.',
    mcpUntrusted: '(description supplied by the server, untrusted)',
  },
};
