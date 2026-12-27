/*
 * A real HTTP server on localhost that keeps what it receives, for the tests that
 * check what goes over the wire.
 */
import http = require('http');
import { AddressInfo } from 'net';

export interface ReceivedRequest {
    method: string;
    url: string;
    headers: http.IncomingHttpHeaders;
    body: Buffer;
}

export interface TestServer {
    url: string;
    requests: ReceivedRequest[];
    close(): Promise<void>;
}

type Answer = (request: ReceivedRequest, response: http.ServerResponse) => void;

export async function startServer(answer: Answer): Promise<TestServer> {
    const requests: ReceivedRequest[] = [];
    const server = http.createServer((incoming, response) => {
        const parts: Buffer[] = [];
        incoming.on('data', (part: Buffer) => parts.push(part));
        incoming.on('end', () => {
            const request = {
                method: incoming.method ?? '',
                url: incoming.url ?? '',
                headers: incoming.headers,
                body: Buffer.concat(parts),
            };
            requests.push(request);
            answer(request, response);
        });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    server.unref(); // a waiting server must not keep a finished test process alive

    return {
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        requests,
        close: () => new Promise(resolve => {
            server.close(() => resolve());
            server.closeAllConnections();
        }),
    };
}

export function sendJson(response: http.ServerResponse, value: unknown, status = 200): void {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(value));
}
