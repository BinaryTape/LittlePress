import type { Bootstrap, ComponentRecord } from './types.ts';

/** A failed Lab request: the HTTP status (0 without a response) and the server's error code. */
export class LabApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, { status = 0, code = 'request_failed' }: { status?: number; code?: string } = {}) {
    super(message);
    this.name = 'LabApiError';
    this.status = status;
    this.code = code;
  }
}

type Fetch = typeof globalThis.fetch;

/**
 * Reads the Atlas Lab HTTP API (catalog/server/server.mjs). `basePath` is where the service is
 * mounted, `/atlas-lab` behind the Playground's proxy. Error messages are in English; callers
 * map `error.code` through `locale.ts` for localized UI text.
 */
export class LabApiClient {
  private readonly fetchImpl: Fetch;
  private readonly basePath: string;

  constructor(fetchImpl: Fetch = globalThis.fetch, basePath = '/') {
    if (typeof fetchImpl !== 'function') throw new TypeError('LabApiClient requires fetch');
    this.fetchImpl = fetchImpl;
    this.basePath = basePath.replace(/\/$/, '');
  }

  bootstrap(options?: { signal?: AbortSignal }): Promise<Bootstrap> { return this.get('/api/lab/bootstrap', options); }
  components(options?: { signal?: AbortSignal }): Promise<ComponentRecord[]> { return this.get('/api/lab/components', options); }
  component(id: string, options?: { signal?: AbortSignal }): Promise<ComponentRecord> { return this.get(`/api/lab/components/${encodeURIComponent(id)}`, options); }

  async get<T>(path: string, { signal }: { signal?: AbortSignal } = {}): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl.call(globalThis, this.basePath + path, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      throw new LabApiError('Could not connect to the Atlas Lab service.', { code: 'network_error' });
    }

    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      if (response.ok) {
        throw new LabApiError('The Atlas Lab service returned unreadable data.', {
          status: response.status,
          code: 'invalid_response',
        });
      }
    }

    if (!response.ok) {
      const error = (payload as { error?: { message?: unknown; code?: unknown } } | null)?.error;
      throw new LabApiError(
        error && typeof error.message === 'string' ? error.message : `Atlas Lab request failed (${response.status}).`,
        {
          status: response.status,
          code: error && typeof error.code === 'string' ? error.code : 'request_failed',
        },
      );
    }
    return payload as T;
  }
}

/** Starts requests so that only the newest one counts: beginning another aborts the previous one. */
export class LatestRequestCoordinator {
  private revision = 0;
  private controller: AbortController | null = null;

  begin(): { signal: AbortSignal; isCurrent: () => boolean } {
    if (this.controller) this.controller.abort();
    const revision = ++this.revision;
    const controller = new AbortController();
    this.controller = controller;
    return {
      signal: controller.signal,
      isCurrent: () => revision === this.revision && !controller.signal.aborted,
    };
  }
}
