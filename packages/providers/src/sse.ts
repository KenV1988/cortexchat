/**
 * Minimal streaming line readers shared by every HTTP-based adapter.
 * Deliberately dependency-free — this is a few dozen lines of code, not
 * worth a package, and keeping the dependency tree thin is part of the
 * "minimum compute" ethos of this project.
 */

/** Yields each complete line of a streamed response body, including a final line with no trailing newline. */
export async function* readLines(response: Response): AsyncGenerator<string> {
  if (!response.body) {
    throw new Error('Response has no readable body for streaming.');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) yield line;
    }
    buffer += decoder.decode();
    if (buffer) yield buffer;
  } finally {
    // Cancelling (rather than only releasing the lock) closes the underlying
    // connection when the consumer stops early — e.g. the user pressed Stop —
    // so the provider stops generating instead of running on unobserved.
    await reader.cancel().catch(() => {});
  }
}

/** Server-Sent-Events reader: yields the payload of every `data:` line. */
export async function* readSSE(response: Response): AsyncGenerator<string> {
  for await (const line of readLines(response)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice('data:'.length).trim();
    if (payload) yield payload;
  }
}
