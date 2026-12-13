import { ProviderError, type GeneratedImage, type ImageGenerationProvider, type ImageGenerationRequest } from '@cortexchat/core';
import { describe, expect, it, vi } from 'vitest';
import { runImageGeneration, runImageJob, type ImageGenerationDeps, type ImageJobDeps } from '../imageGeneration';

function fakeProvider(overrides: Partial<ImageGenerationProvider> = {}): ImageGenerationProvider & { calls: ImageGenerationRequest[] } {
  const calls: ImageGenerationRequest[] = [];
  return {
    id: 'fake',
    local: true,
    calls,
    availability: async () => ({ available: true }),
    generate: async (request) => {
      calls.push(request);
      const image: GeneratedImage = { mime: 'image/png', bytes: new Uint8Array([0x89]), width: request.width!, height: request.height!, model: 'fake:m', local: true, seed: 1 };
      return image;
    },
    ...overrides,
  };
}

function deps(overrides: Partial<ImageGenerationDeps> = {}): ImageGenerationDeps & { order: string[] } {
  const order: string[] = [];
  return {
    order,
    provider: fakeProvider(),
    localOnly: () => false,
    schedule: async (task) => {
      order.push('slot');
      return task(new AbortController().signal);
    },
    prepare: async () => {
      order.push('guard');
      return { notes: ['checked'] };
    },
    ...overrides,
  };
}

describe('runImageGeneration', () => {
  it('takes a slot, runs the guard, then generates at the normalised size', async () => {
    const provider = fakeProvider();
    const d = deps({ provider });
    const outcome = await runImageGeneration({ prompt: 'a boat', width: 500, height: 700 }, d);
    expect(d.order).toEqual(['slot', 'guard']);
    expect(provider.calls[0]).toMatchObject({ prompt: 'a boat', width: 512, height: 704 });
    expect(outcome.notes).toEqual(['checked']);
    expect(outcome.image.width).toBe(512);
  });

  it('refuses when no picture generator is set up', async () => {
    await expect(runImageGeneration({ prompt: 'x' }, deps({ provider: undefined }))).rejects.toMatchObject({ kind: 'unreachable' });
  });

  it('refuses a hosted provider in local-only mode before anything else', async () => {
    const availability = vi.fn(async () => ({ available: true as const }));
    const hosted = fakeProvider({ local: false, availability });
    const d = deps({ provider: hosted, localOnly: () => true });
    await expect(runImageGeneration({ prompt: 'x' }, d)).rejects.toMatchObject({ kind: 'auth' });
    expect(availability).not.toHaveBeenCalled();
    expect(d.order).toEqual([]);
  });

  it("reports the provider's own reason when it cannot run, without taking a slot", async () => {
    const d = deps({ provider: fakeProvider({ availability: async () => ({ available: false, reason: 'sd-server has no model' }) }) });
    await expect(runImageGeneration({ prompt: 'x' }, d)).rejects.toThrow('sd-server has no model');
    expect(d.order).toEqual([]);
  });

  it('does not generate when the guard refuses', async () => {
    const provider = fakeProvider();
    const d = deps({
      provider,
      prepare: async () => {
        throw new ProviderError('sdcpp', 'out_of_memory', 'Not enough free memory');
      },
    });
    await expect(runImageGeneration({ prompt: 'x' }, d)).rejects.toMatchObject({ kind: 'out_of_memory' });
    expect(provider.calls).toHaveLength(0);
  });

  it('does not generate when the slot was taken back during the guard', async () => {
    const provider = fakeProvider();
    const controller = new AbortController();
    const d = deps({
      provider,
      schedule: async (task) => task(controller.signal),
      prepare: async () => {
        controller.abort();
        return { notes: [] };
      },
    });
    await expect(runImageGeneration({ prompt: 'x' }, d)).rejects.toThrow();
    expect(provider.calls).toHaveLength(0);
  });

  it('passes a signal that fires when the caller cancels', async () => {
    const caller = new AbortController();
    let seen: AbortSignal | undefined;
    const provider = fakeProvider({
      generate: async (request) => {
        seen = request.signal;
        caller.abort();
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      },
    });
    await expect(runImageGeneration({ prompt: 'x', signal: caller.signal }, deps({ provider }))).rejects.toThrow('aborted');
    expect(seen?.aborted).toBe(true);
  });

  it('refuses a result whose origin differs from the provider (a "local" picture made elsewhere)', async () => {
    const provider = fakeProvider({
      generate: async () => ({ mime: 'image/png', bytes: new Uint8Array([0x89]), width: 512, height: 512, model: 'x', local: false }),
    });
    await expect(runImageGeneration({ prompt: 'x' }, deps({ provider }))).rejects.toMatchObject({ kind: 'server' });
  });
});

describe('runImageJob', () => {
  const JOB_ID = '11111111-2222-4333-8444-555555555555';
  const payload = { prompt: 'a red boat', width: 512, height: 512, seed: 42, conversationId: 'c1' };
  const job = (over: Partial<{ attempts: number; maxAttempts: number; payload: unknown }> = {}) => ({ id: JOB_ID, payload, attempts: 1, maxAttempts: 3, ...over });
  const image: GeneratedImage = { mime: 'image/png', bytes: new Uint8Array([0x89]), width: 512, height: 512, model: 'sdcpp:m', local: true, seed: 42 };

  function jobDeps(over: Partial<ImageJobDeps> = {}) {
    const store = {
      get: vi.fn(() => undefined),
      storePicture: vi.fn(async () => ({}) as never),
      recordPictureFailure: vi.fn(() => ({}) as never),
    };
    const deps: ImageJobDeps = {
      generate: vi.fn(async () => ({ image, notes: [] })),
      store,
      conversationGone: () => false,
      ...over,
    };
    return { deps, store };
  }

  it('generates with the fixed seed and stores the picture under the job id', async () => {
    const { deps, store } = jobDeps();
    await runImageJob(job(), deps);
    expect(deps.generate).toHaveBeenCalledWith({ prompt: 'a red boat', width: 512, height: 512, seed: 42 });
    expect(store.storePicture).toHaveBeenCalledWith(
      expect.objectContaining({ id: JOB_ID, prompt: 'a red boat', conversationId: 'c1', model: 'sdcpp:m', local: true, seed: 42, bytes: image.bytes }),
    );
  });

  it('does nothing when the picture was already stored before an interruption', async () => {
    const { deps, store } = jobDeps();
    store.get.mockReturnValue({ id: JOB_ID } as never);
    await runImageJob(job(), deps);
    expect(deps.generate).not.toHaveBeenCalled();
  });

  it('makes nothing for a conversation deleted while the picture waited', async () => {
    const { deps, store } = jobDeps({ conversationGone: () => true });
    await runImageJob(job(), deps);
    expect(deps.generate).not.toHaveBeenCalled();
    expect(store.recordPictureFailure).not.toHaveBeenCalled();
  });

  it('ignores a malformed payload without generating', async () => {
    const { deps } = jobDeps();
    await runImageJob(job({ payload: { prompt: '' } }), deps);
    expect(deps.generate).not.toHaveBeenCalled();
  });

  it('records a failure a retry cannot fix at once, with its reason', async () => {
    const { deps, store } = jobDeps({
      generate: async () => {
        throw new ProviderError('sdcpp', 'out_of_memory', 'Not enough free memory');
      },
    });
    await runImageJob(job(), deps);
    expect(store.recordPictureFailure).toHaveBeenCalledWith(expect.objectContaining({ id: JOB_ID }), 'Not enough free memory');
  });

  it('throws a passing failure so the queue retries it, and records it on the last attempt', async () => {
    const unreachable = async () => {
      throw new ProviderError('sdcpp', 'unreachable', 'sd-server is not answering');
    };
    const first = jobDeps({ generate: unreachable });
    await expect(runImageJob(job({ attempts: 1 }), first.deps)).rejects.toThrow('not answering');
    expect(first.store.recordPictureFailure).not.toHaveBeenCalled();

    const last = jobDeps({ generate: unreachable });
    await runImageJob(job({ attempts: 3 }), last.deps);
    expect(last.store.recordPictureFailure).toHaveBeenCalledWith(expect.objectContaining({ id: JOB_ID }), 'sd-server is not answering');
  });
});
