export async function readStdinText(): Promise<string> {
  if (process.stdin.isTTY) {
    return '';
  }

  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

export async function readStdinJson(): Promise<Record<string, unknown>> {
  const raw = await readStdinText();
  if (!raw) {
    throw new Error('Empty stdin payload');
  }
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Expected JSON object on stdin');
  }
  return parsed as Record<string, unknown>;
}
