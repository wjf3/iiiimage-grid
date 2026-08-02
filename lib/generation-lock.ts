type GlobalWithQueue = typeof globalThis & { __iiiimageGridQueue?: Promise<void> };

const sharedGlobal = globalThis as GlobalWithQueue;

export async function withGenerationLock<T>(task: () => Promise<T>) {
  const previous = sharedGlobal.__iiiimageGridQueue ?? Promise.resolve();
  let release = () => {};
  sharedGlobal.__iiiimageGridQueue = new Promise<void>((resolve) => {
    release = resolve;
  });

  await previous;
  try {
    return await task();
  } finally {
    release();
  }
}
