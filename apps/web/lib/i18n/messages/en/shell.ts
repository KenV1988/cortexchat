export const shell = {
  status: {
    label: 'Status',
    runtimeReady: 'Local AI ready',
    runtimeDown: 'Local AI not running',
    runtimeNoModel: 'No model installed',
    runtimeChecking: 'Checking local AI…',
    model: 'Model: {model}',
    noModel: 'No model',
    offline: 'Offline mode',
    offlineHint: 'The app sends nothing outside this computer',
    localOnly: 'Local only',
    localOnlyHint: 'Hosted models are switched off',
    online: 'Online features allowed',
    onlineHint: 'Hosted models or internet research can be used when you choose them',
    activeTasks: { zero: 'No active tasks', one: '{count} active task', other: '{count} active tasks' },
    backgroundPaused: 'Background work paused',
    openDetails: 'Open system details',
    fixRuntime: 'Set up local AI',
  },
  theme: {
    label: 'Theme',
    light: 'Light',
    dark: 'Dark',
    system: 'System',
    contrast: 'Stronger contrast',
  },
  language: {
    label: 'Language',
  },
  panel: {
    label: 'Context panel',
    open: 'Show context panel',
    close: 'Hide context panel',
  },
  toast: {
    dismiss: 'Dismiss',
    region: 'Notifications',
  },
  dialog: {
    close: 'Close dialog',
  },
  error: {
    title: 'Something went wrong on this page',
    body: 'Your conversations and data are not affected. You can try again.',
    reload: 'Reload page',
  },
  notFound: {
    title: 'Page not found',
    body: 'The address does not match anything in CortexChat.',
    home: 'Go to chat',
  },
};
