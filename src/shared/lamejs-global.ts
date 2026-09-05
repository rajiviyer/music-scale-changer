export type LameMp3Encoder = {
  encodeBuffer(left: Int16Array, right?: Int16Array): Int8Array;
  flush(): Int8Array;
};

type LamejsGlobal = {
  Mp3Encoder: new (channels: number, sampleRate: number, kbps: number) => LameMp3Encoder;
};

declare global {
  var lamejs: LamejsGlobal | undefined;
}

function getLamejsGlobal(): LamejsGlobal {
  const lamejs = globalThis.lamejs;
  if (typeof lamejs?.Mp3Encoder !== 'function') {
    throw new Error('lamejs not loaded — reload the extension from the latest dist/ build');
  }
  return lamejs;
}

export function ensureLamejsReady(): Promise<void> {
  if (typeof globalThis.lamejs?.Mp3Encoder === 'function') {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error('Timed out waiting for lame.min.js'));
    }, 5000);

    const check = (): void => {
      if (typeof globalThis.lamejs?.Mp3Encoder === 'function') {
        window.clearTimeout(timer);
        resolve();
        return;
      }
      window.setTimeout(check, 50);
    };

    check();
  });
}

export function createMp3Encoder(
  channels: number,
  sampleRate: number,
  kbps: number,
): LameMp3Encoder {
  const { Mp3Encoder } = getLamejsGlobal();
  return new Mp3Encoder(channels, sampleRate, kbps);
}
