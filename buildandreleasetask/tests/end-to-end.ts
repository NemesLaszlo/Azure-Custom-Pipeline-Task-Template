import fs = require('fs');
import os = require('os');
import path = require('path');
import tmrm = require('azure-pipelines-task-lib/mock-run');
import { validInputs } from './fakes';
import { sendJson, startServer } from './server';

/*
 * Runs the task with its real HTTP client and upload code against a server in this process.
 * The other scripts use fakes, so this is the one that loads every module on each Node version.
 */
async function main(): Promise<void> {
    const server = await startServer((request, response) => {
        console.log(`[server] ${request.method} ${request.url} ${request.body.length} bytes`);
        if (request.url.endsWith('/initialize')) {
            sendJson(response, { fileId: 'f1' });
        } else if (request.method === 'GET') {
            sendJson(response, { id: 'demo', versions: [] });
        } else {
            sendJson(response, { versionId: 'v-new', versionString: '1.2.3', isActive: true });
        }
    });

    console.log(`[test] node ${process.versions.node.split('.')[0]}`);
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'end-to-end-'));
    fs.writeFileSync(path.join(folder, 'installer.zip'), Buffer.alloc(1024 * 1024 + 5));
    process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true }));

    const runner = new tmrm.TaskMockRunner(path.join(__dirname, '..', 'index.js'));
    const inputs = { ...validInputs, apiUrl: server.url, workingDirectory: folder, chunkSizeMb: '1' };
    for (const [name, value] of Object.entries(inputs)) {
        runner.setInput(name, value);
    }
    runner.run();
}

void main();
