import assert = require('assert');
import crypto = require('crypto');
import fs = require('fs');
import os = require('os');
import path = require('path');
import { Readable } from 'stream';
import { ApiClient, ApiClientOptions, ApiError } from '../apiClient';
import { uploadFileInChunks } from '../fileUpload';
import { sendJson, startServer, TestServer } from './server';

/*
 * Tests of apiClient.ts and fileUpload.ts against a real HTTP server on localhost.
 * They run on the Node version that runs mocha.
 */

const quiet = () => undefined;

describe('HTTP client', function () {
    this.timeout(30_000);

    let server: TestServer;
    let answer: Parameters<typeof startServer>[0];

    beforeEach(async () => {
        answer = (_request, response) => sendJson(response, { ok: true });
        server = await startServer((request, response) => answer(request, response));
    });
    afterEach(() => server.close());

    function client(options: Partial<ApiClientOptions> = {}): ApiClient {
        return new ApiClient({ baseUrl: server.url, token: 'secret-token', log: quiet, ...options });
    }

    async function errorOf(work: Promise<unknown>): Promise<Error> {
        try {
            await work;
        } catch (err) {
            assert.ok(err instanceof Error, 'should throw an Error object');
            return err;
        }
        throw new assert.AssertionError({ message: 'should have failed' });
    }

    it('sends the token and asks for no special format', async () => {
        assert.deepStrictEqual(await client().get('/api/items/a%2Fb'), { ok: true });

        const [request] = server.requests;
        assert.strictEqual(request.method, 'GET');
        assert.strictEqual(request.url, '/api/items/a%2Fb');
        assert.strictEqual(request.headers.authorization, 'Bearer secret-token');
        assert.strictEqual(request.headers.accept, '*/*');
        assert.strictEqual(request.headers['content-type'], undefined);
    });

    it('sends JSON bodies', async () => {
        await client().post('/create', { name: 'é' });
        await client().put('/edit', { name: 'b', left: undefined, none: null });

        const [post, put] = server.requests;
        assert.strictEqual(post.method, 'POST');
        assert.strictEqual(post.headers['content-type'], 'application/json');
        assert.strictEqual(post.headers['content-length'], '13');
        assert.strictEqual(post.body.toString(), '{"name":"é"}');
        assert.strictEqual(put.method, 'PUT');
        assert.strictEqual(put.body.toString(), '{"name":"b","none":null}');
    });

    it('keeps the path of the base URL, with or without a slash at the end', async () => {
        await client({ baseUrl: `${server.url}/base` }).get('/api');
        await client({ baseUrl: `${server.url}/base/` }).get('api');

        assert.deepStrictEqual(server.requests.map(r => r.url), ['/base/api', '/base/api']);
    });

    it('accepts a base URL with a user name and password and sends the token', async () => {
        const lines: string[] = [];
        await client({ baseUrl: server.url.replace('//', '//user:pass@'), log: line => lines.push(line) }).get('/api');

        assert.strictEqual(server.requests[0].headers.authorization, 'Bearer secret-token');
        assert.ok(!lines.join().includes('pass'), 'should not log the password');
    });

    it('fails readably on a base URL that is not a URL', async () => {
        const err = await errorOf(client({ baseUrl: 'example' }).get('/api'));
        assert.strictEqual(err.message, 'Not a valid URL: example/api');
    });

    for (const status of [301, 302, 307, 308]) {
        it(`follows a ${status} redirect`, async () => {
            answer = (request, response) => {
                if (request.url === '/old') {
                    response.writeHead(status, { Location: '/new' }).end();
                } else {
                    sendJson(response, { from: request.url });
                }
            };
            assert.deepStrictEqual(await client().get('/old'), { from: '/new' });
            assert.strictEqual(server.requests[1].headers.authorization, 'Bearer secret-token');
        });
    }

    it('reports the status and the body of an error answer', async () => {
        answer = (_request, response) => sendJson(response, { error: 'no such product' }, 500);
        const err = await errorOf(client().get('/api'));

        assert.ok(err instanceof ApiError);
        assert.strictEqual(err.status, 500);
        assert.strictEqual(err.body, '{"error":"no such product"}');
        assert.strictEqual(err.message, `GET ${server.url}/api failed with HTTP 500: {"error":"no such product"}`);
    });

    it('reports the status of an error answer without a body', async () => {
        answer = (_request, response) => response.writeHead(401).end();
        const err = await errorOf(client().get('/api'));

        assert.ok(err instanceof ApiError);
        assert.strictEqual(err.message, `GET ${server.url}/api failed with HTTP 401`);
    });

    it('names the address when the connection is refused', async () => {
        await server.close();
        const { host } = new URL(server.url);
        const err = await errorOf(client().get('/api'));

        assert.match(err.message, new RegExp(`^GET ${server.url}/api failed: .*ECONNREFUSED ${host}`));
    });

    it('names every address when a host has several and all refuse', async () => {
        await server.close();
        const err = await errorOf(client({ baseUrl: server.url.replace('127.0.0.1', 'localhost') }).get('/api'));

        assert.match(err.message, /ECONNREFUSED 127\.0\.0\.1/);
    });

    it('fails readably when the connection breaks in the middle of the answer', async () => {
        answer = (_request, response) => {
            response.writeHead(200, { 'Content-Length': '100' });
            response.write('{"ok":', () => response.destroy());
        };
        const err = await errorOf(client().get('/api'));
        assert.match(err.message, /^GET .*\/api failed: terminated: \w+/);
    });

    it('fails on an empty answer', async () => {
        answer = (_request, response) => response.writeHead(200).end();
        const err = await errorOf(client().post('/create', {}));
        assert.strictEqual(err.message, `POST ${server.url}/create returned HTTP 200 with an empty response`);
    });

    it('accepts an empty answer when the client is told to', async () => {
        answer = (_request, response) => response.writeHead(204).end();
        assert.strictEqual(await client({ allowEmptyResponse: true }).post('/create', {}), undefined);
    });

    it('fails on an answer that is not JSON', async () => {
        answer = (_request, response) => response.writeHead(200).end('<html>');
        const err = await errorOf(client().get('/api'));
        assert.strictEqual(err.message, `GET ${server.url}/api returned HTTP 200 with a non-JSON response: <html>`);
    });

    it('waits for a slow answer', async () => {
        answer = (_request, response) => setTimeout(() => sendJson(response, { ok: true }), 1_500);
        assert.deepStrictEqual(await client().get('/api'), { ok: true });
    });

    it('gives up after the time limit when one is set', async () => {
        answer = quiet;
        const err = await errorOf(client({ timeoutMs: 200 }).get('/api'));
        assert.match(err.message, /failed: .*timeout/);
    });

    it('does not show the token when it cannot be sent', async () => {
        const err = await errorOf(client({ token: 'bad\ntoken' }).get('/api'));
        assert.match(err.message, /failed: .*Bearer \*\*\*/);
        assert.ok(!err.message.includes('bad'), err.message);
    });

    it('logs when a request is sent and how it ended', async () => {
        const lines: string[] = [];
        await client({ log: line => lines.push(line) }).get('/api');
        assert.deepStrictEqual(lines, [`Sending HTTP GET to ${server.url}/api`, 'HTTP request success']);
    });

    it('reports the reason when the data to send cannot be read', async () => {
        const data = new Readable({ read() { this.destroy(new Error('disk is gone')); } });
        const err = await errorOf(client().sendBinary('/append', data, 10));
        assert.match(err.message, /disk is gone/);
    });

    describe('file upload', () => {
        let folder: string;

        beforeEach(() => {
            folder = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-'));
            answer = (request, response) =>
                sendJson(response, request.method === 'GET' ? { fileId: 'id 1' } : { appended: request.body.length });
        });
        afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

        function file(content: Buffer | string): string {
            const filePath = path.join(folder, 'file.zip');
            fs.writeFileSync(filePath, content);
            return filePath;
        }

        it('sends a large file in chunks with the right length and bytes', async () => {
            const chunk = 16 * 1024 * 1024;
            const content = crypto.randomBytes(2 * chunk + 123);

            assert.strictEqual(await uploadFileInChunks(client(), file(content), chunk), 'id 1');

            const [init, ...chunks] = server.requests;
            assert.strictEqual(`${init.method} ${init.url}`, 'GET /api/file-upload/initialize');
            assert.deepStrictEqual(chunks.map(r => r.headers['content-length']), [String(chunk), String(chunk), '123']);
            for (const request of chunks) {
                assert.strictEqual(`${request.method} ${request.url}`, 'POST /api/file-upload/id%201/append');
                assert.strictEqual(request.headers['content-type'], 'application/octet-stream');
                assert.strictEqual(request.headers['transfer-encoding'], undefined);
            }
            assert.ok(Buffer.concat(chunks.map(r => r.body)).equals(content), 'should send every byte in order');
        });

        it('sends a file that fits exactly into one chunk once', async () => {
            await uploadFileInChunks(client(), file('12345678'), 8);
            assert.deepStrictEqual(server.requests.slice(1).map(r => r.body.toString()), ['12345678']);
        });

        it('stops at the first chunk that fails', async () => {
            answer = (request, response) => {
                if (request.method === 'GET') {
                    sendJson(response, { fileId: 'f' });
                } else {
                    sendJson(response, { error: 'disk full' }, server.requests.length === 3 ? 500 : 200);
                }
            };
            const err = await errorOf(uploadFileInChunks(client(), file('123456'), 2));
            assert.match(err.message, /HTTP 500: {"error":"disk full"}/);
            assert.strictEqual(server.requests.length, 3);
        });

        it('fails when the server gives no file id', async () => {
            answer = (_request, response) => sendJson(response, {});
            const err = await errorOf(uploadFileInChunks(client(), file('1'), 2));
            assert.strictEqual(err.message, 'Upload initialisation did not return a file id.');
        });

        it('sends nothing for a missing file, an empty file or a folder', async () => {
            const missing = await errorOf(uploadFileInChunks(client(), path.join(folder, 'no.zip'), 2));
            assert.match(missing.message, /^File not found: /);
            const empty = await errorOf(uploadFileInChunks(client(), file(''), 2));
            assert.match(empty.message, /^File is empty: /);
            const directory = await errorOf(uploadFileInChunks(client(), folder, 2));
            assert.match(directory.message, /^Path is not a file: /);
            assert.strictEqual(server.requests.length, 0);
        });
    });
});
