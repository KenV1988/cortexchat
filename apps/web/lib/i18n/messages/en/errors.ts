export const errors = {
  dataSafe: 'Your saved data is not affected.',
  retrySafe: 'It is safe to try again.',
  generic: {
    title: 'That did not work',
    body: 'Something went wrong inside CortexChat. The details are in the application log.',
  },
  network: {
    title: 'CortexChat is not responding',
    body: 'The app in this window cannot reach its own background service. It may still be starting, or it has stopped. Wait a moment and try again; if this continues, restart CortexChat.',
  },
  notFound: {
    title: 'Not found',
    body: 'This item no longer exists. It may have been deleted.',
  },
  invalid: {
    title: 'That request was not accepted',
    body: 'Some of the information was missing or not in the expected form.',
  },
  conflict: {
    title: 'That cannot be done right now',
    body: 'Something else changed this in the meantime, or another operation is still running.',
  },
  tooLarge: {
    title: 'Too large',
    body: 'The file or text is larger than CortexChat accepts.',
  },
  signedOut: {
    title: 'Please sign in again',
    body: 'Your session has ended.',
  },
  forbidden: {
    title: 'Not allowed',
    body: 'This is switched off by a privacy or permission setting.',
  },
  busy: {
    title: 'Busy',
    body: 'CortexChat is doing as much as this computer allows at the moment. Try again shortly.',
  },
  unavailable: {
    title: 'Not available right now',
    body: 'A part CortexChat needs for this is not running.',
  },
  storage: {
    title: 'Not enough disk space',
    body: 'There is not enough free space on the disk to finish this.',
  },
  runtimeDown: {
    title: 'Local AI is not running',
    body: 'CortexChat could not reach Ollama on this computer. Start Ollama, or open the setup guide.',
    action: 'Open setup',
  },
  modelMissing: {
    title: 'No model can answer',
    body: 'No installed model fits this request. Install a model, or choose a different one.',
    action: 'Open models',
  },
  resources: {
    title: 'Not enough memory for this model',
    body: 'Loading it would leave the computer short of memory. Close other programs, choose a smaller model or lower the context size.',
  },
  internetOff: {
    title: 'Internet research is off',
    body: 'Offline or local-only mode is on, so nothing was sent.',
  },
  searchProvider: {
    title: 'The search service did not answer',
    body: 'The configured search service could not be reached or refused the request.',
  },
};
