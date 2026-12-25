// Preloaded by test_runjs.js (node -r) to start runtime/run.js for real
// without the Logto image: the database steps "succeed" at once and "Logto"
// keeps running. test_runjs.js answers /api/status on Logto's port itself.
'use strict';

const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

childProcess.spawn = (command, args) => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  const exit = (code) => {
    child.exitCode = code;
    child.stdout.end();
    child.stderr.end();
    child.emit('exit', code, null);
  };
  child.kill = () => setImmediate(exit, 0);
  if (!(command === 'node' && args[0] === '.')) setImmediate(exit, 0);
  return child;
};
