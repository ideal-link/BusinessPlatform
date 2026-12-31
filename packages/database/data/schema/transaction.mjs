import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';

const current = new AsyncLocalStorage();

// Waiting on the outer SDK queue from its own transaction would deadlock.
export function outsideTransaction() {
  assert.ok(!current.getStore(), 'USE_TRANSACTION_HANDLE');
}

// A failed statement aborts the unit even if the caller catches its error.
// Drain any outstanding statement before the driver commits or rolls back.
export async function scopedTransaction(bind, work) {
  assert.equal(typeof work, 'function', 'TRANSACTION_CALLBACK_REQUIRED');
  let active = true;
  let tail = Promise.resolve();
  function dispatch(operation) {
    if (!active) return Promise.reject(new Error('TRANSACTION_CLOSED'));
    // The callback is guarded against re-entry. Internal steps can open and close
    // their own private bootstrap handle without re-entering the caller's queue.
    tail = tail.then(() => current.exit(operation));
    tail.catch(() => {});
    return tail;
  }
  try {
    return await current.run(true, () => work(Object.freeze(bind(dispatch))));
  } finally {
    active = false;
    await tail;
  }
}
