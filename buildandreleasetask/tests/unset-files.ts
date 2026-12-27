import path = require('path');
import tmrm = require('azure-pipelines-task-lib/mock-run');
import { configureRunner } from './fakes';

// The agent passes the sources folder for a filePath input that was left empty.
const sources = path.join(__dirname, '..');
process.env.BUILD_SOURCESDIRECTORY = sources;

const runner = new tmrm.TaskMockRunner(path.join(__dirname, '..', 'index.js'));
configureRunner(runner, { secondaryFilePath: sources });
runner.run();
