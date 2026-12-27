// Builds, tests and packages the extension into dist/*.vsix.
//
// The package is put together in dist/stage from what the task needs at run time:
// the compiled code, task.json, the icon and the production node_modules. Sources,
// tests and dev dependencies stay out of it, and your own node_modules stay as they are.
//
// Usage: node scripts/package.js [--skip-tests]
//   --skip-tests   package without running the test suite
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const taskFolder = 'buildandreleasetask';
const taskDir = path.join(root, taskFolder);
const stage = path.join(root, 'dist', 'stage');
const manifest = 'vss-extension.json';
const skipTests = process.argv.includes('--skip-tests');

// .taskkey is left behind when the task runs locally; it must never ship.
const leaveOut = ['node_modules', 'tests', 'tsconfig.json', '.taskkey'];

function run(command, cwd = root) {
    console.log(`\n> ${command}`);
    execSync(command, { cwd, stdio: 'inherit' });
}

function belongsInPackage(source) {
    return !leaveOut.includes(path.basename(source)) && !/\.(ts|map|log)$/.test(source);
}

run(skipTests ? 'npm run build' : 'npm test', taskDir); // npm test builds first

fs.rmSync(stage, { recursive: true, force: true });
try {
    fs.cpSync(taskDir, path.join(stage, taskFolder), { recursive: true, filter: belongsInPackage });
    for (const name of [manifest, 'overview.md', 'images']) {
        const source = path.join(root, name);
        if (fs.existsSync(source)) { // an extension without a gallery description has no overview.md
            fs.cpSync(source, path.join(stage, name), { recursive: true });
        }
    }
    run('npm ci --omit=dev', path.join(stage, taskFolder));

    // --no-install: without it npx would download an unrelated package called "tfx" when tfx-cli is missing.
    run(`npx --no-install tfx extension create --root dist/stage --manifest-globs ${manifest} --output-path dist`);
} finally {
    fs.rmSync(stage, { recursive: true, force: true });
}
