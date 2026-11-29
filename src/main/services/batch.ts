import { assertSafeHttpUrl } from '../security/urlGuard.js';

export const parseBatchFileContent = (content: string): string[] => {
  const urls: string[] = [];
  const lines = content.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line || ['#', ';', ']'].includes(line.charAt(0))) continue;
    try {
      urls.push(assertSafeHttpUrl(line, `Batch URL on line ${index + 1}`));
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Invalid batch entry on line ${index + 1}: ${reason}`);
    }
  }
  return urls;
};

export const runWithConcurrency = async <T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> => {
  const results: R[] = [];
  let nextIndex = 0;
  const width = Math.max(1, Math.min(concurrency, items.length));

  const runNext = async (): Promise<void> => {
    const currentIndex = nextIndex;
    nextIndex += 1;
    if (currentIndex >= items.length) return;
    results[currentIndex] = await worker(items[currentIndex], currentIndex);
    await runNext();
  };

  await Promise.all(Array.from({ length: width }, () => runNext()));
  return results;
};
