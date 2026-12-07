// Regression test for the mid-turn review: a successful operation must not be reported as failed
// when only its result audit record cannot be written.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { invoke } from '../src/core/server.mjs';
import { runtimeFor, tempDir, textOf } from './helpers.mjs';

let root;
before(() => {
  root = tempDir('dc2-rev3-');
});

test('a completed write is not reported as failed when the result audit record fails', async () => {
  const rt = await runtimeFor(root);
  const target = path.join(root, 'completed.txt');
  // Intent records succeed; result records throw, as if the disk filled up after the intent.
  const flakyAudit = {
    record(event) {
      if (event.phase === 'result') throw new Error('ENOSPC: simulated');
    },
    tail: () => [],
  };
  const r = await invoke({ registry: rt.registry, audit: flakyAudit, ctx: rt.ctx }, 'write_file', {
    path: target,
    content: 'done',
  });
  assert.notEqual(r.isError, true, 'the operation succeeded, so it must not be an error');
  assert.equal(fs.readFileSync(target, 'utf8'), 'done');
  assert.match(textOf(r), /\[AUDIT_RESULT_NOT_RECORDED\]/, 'the client must be told the result is unrecorded');
});

test('a failed operation is still reported as failed when its result record also fails', async () => {
  const rt = await runtimeFor(root);
  const flakyAudit = {
    record(event) {
      if (event.phase === 'result') throw new Error('ENOSPC: simulated');
    },
    tail: () => [],
  };
  const r = await invoke({ registry: rt.registry, audit: flakyAudit, ctx: rt.ctx }, 'read_file', {
    path: path.join(root, 'missing-file.txt'),
  });
  assert.equal(r.isError, true);
});
