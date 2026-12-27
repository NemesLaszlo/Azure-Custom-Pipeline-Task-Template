import tl = require('azure-pipelines-task-lib/task');
import { Readable } from 'stream';
import { Agent, fetch, Response } from 'undici';

/**
 * Thrown when the API answers with a non-2xx status. Carries the status code and
 * response body so callers (and the task log) can show something useful.
 */
export class ApiError extends Error {
    constructor(
        public readonly status: number,
        public readonly method: string,
        public readonly url: string,
        public readonly body: string,
    ) {
        super(`${method} ${url} failed with HTTP ${status}${body ? `: ${truncate(body, 500)}` : ''}`);
        this.name = 'ApiError';
    }
}

export interface ApiClientOptions {
    /** Base URL of the API, e.g. https://my-service.example.com */
    baseUrl: string;
    /** Bearer token sent in the Authorization header. */
    token: string;
    /** Longest time a whole request may take. Without it the client waits as long as the server needs. */
    timeoutMs?: number;
    /** Accept a successful answer without a body (the call returns undefined). Without it such an answer is an error. */
    allowEmptyResponse?: boolean;
    /** Receives one line when a request is sent and one when it is answered. Defaults to `tl.debug`. */
    log?: (line: string) => void;
}

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * Minimal JSON/binary HTTP client.
 *
 * It uses `fetch` from the `undici` package because the one built into Node gives
 * up when a server needs more than 300 seconds to answer, and that limit cannot be
 * changed without `undici`.
 *
 * Keep this class free of task-specific knowledge: it should only know how to
 * talk HTTP, not what the endpoints mean.
 */
export class ApiClient {
    private readonly baseUrl: string;
    private readonly token: string;
    private readonly timeoutMs?: number;
    private readonly allowEmptyResponse: boolean;
    private readonly log: (line: string) => void;

    private readonly dispatcher = new Agent({
        // 0 switches a time limit off.
        headersTimeout: 0,
        bodyTimeout: 0,
        connect: { timeout: 0 },
        // 0 opens a connection per request, so a request never fails on one the server has just closed.
        pipelining: 0,
    });

    constructor(options: ApiClientOptions) {
        this.baseUrl = options.baseUrl.endsWith('/') ? options.baseUrl : `${options.baseUrl}/`;
        this.token = options.token;
        this.timeoutMs = options.timeoutMs;
        this.allowEmptyResponse = options.allowEmptyResponse ?? false;
        this.log = options.log ?? (line => tl.debug(line));
    }

    get<T>(path: string): Promise<T> {
        return this.send<T>('GET', path);
    }

    post<T>(path: string, body?: unknown): Promise<T> {
        return this.sendJson<T>('POST', path, body);
    }

    put<T>(path: string, body?: unknown): Promise<T> {
        return this.sendJson<T>('PUT', path, body);
    }

    /** Sends `length` raw bytes (for example one chunk of a file) as application/octet-stream. */
    async sendBinary<T>(path: string, data: Readable, length: number, method: HttpMethod = 'POST'): Promise<T> {
        // A read error reaches the caller through the request. This listener covers the case
        // where the request has failed first and nobody reads the stream any more.
        data.on('error', () => undefined);
        try {
            return await this.send<T>(
                method,
                path,
                { 'Content-Type': 'application/octet-stream', 'Content-Length': String(length) },
                data,
            );
        } finally {
            data.destroy();
        }
    }

    private sendJson<T>(method: HttpMethod, path: string, body: unknown): Promise<T> {
        return body === undefined
            ? this.send<T>(method, path)
            : this.send<T>(method, path, { 'Content-Type': 'application/json' }, JSON.stringify(body));
    }

    private async send<T>(
        method: HttpMethod,
        path: string,
        headers: Record<string, string> = {},
        body?: string | Readable,
    ): Promise<T> {
        const url = this.resolveUrl(path);
        this.log(`Sending HTTP ${method} to ${url}`);

        let response: Response;
        let text: string;
        try {
            response = await fetch(url, {
                method,
                headers: { Authorization: `Bearer ${this.token}`, ...headers },
                body,
                duplex: 'half', // required by fetch when the body is a stream
                redirect: 'follow',
                signal: this.timeoutMs === undefined ? undefined : AbortSignal.timeout(this.timeoutMs),
                dispatcher: this.dispatcher,
            });
            // The status of a failed request matters more than a body that cannot be read.
            text = response.ok ? await response.text() : await response.text().catch(() => '');
        } catch (err) {
            // Network-level failure: DNS, connection refused, timeout, TLS, ...
            throw new Error(`${method} ${url} failed: ${this.describeError(err)}`, { cause: err });
        }

        if (!response.ok) {
            this.log(`HTTP request failed. Code: ${response.status}`);
            throw new ApiError(response.status, method, url, text);
        }

        this.log('HTTP request success');
        if (!text && this.allowEmptyResponse) {
            return undefined as T;
        }
        try {
            return JSON.parse(text) as T;
        } catch {
            const answer = text ? `a non-JSON response: ${truncate(text, 200)}` : 'an empty response';
            throw new Error(`${method} ${url} returned HTTP ${response.status} with ${answer}`);
        }
    }

    private resolveUrl(path: string): string {
        const address = this.baseUrl + path.replace(/^\//, '');
        if (!URL.canParse(address)) {
            throw new Error(`Not a valid URL: ${address}`);
        }
        const url = new URL(address);
        // fetch refuses a URL with a user name or password in it; the token is what signs the request in.
        url.username = '';
        url.password = '';
        return url.href;
    }

    private describeError(err: unknown): string {
        const messages: string[] = [];
        for (let current = err; current instanceof Error; current = current.cause) {
            // When every address of a host refuses the connection, only the inner errors have a message.
            messages.push(current instanceof AggregateError && !current.message
                ? current.errors.map(inner => (inner instanceof Error ? inner.message : String(inner))).join(', ')
                : current.message);
        }
        // The message about an invalid header value contains the value.
        return (messages.filter(Boolean).join(': ') || String(err)).replaceAll(`Bearer ${this.token}`, 'Bearer ***');
    }
}

function truncate(text: string, maxLength: number): string {
    return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
}
