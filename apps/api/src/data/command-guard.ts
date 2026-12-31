import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'

// The SDK poisons a transaction on a failed statement. Remember failures that
// occur before dispatch as well, even if the caller catches the rejection.
const current = new AsyncLocalStorage<(cause: unknown) => void>()

export function outsideCommand() {
  const fail = current.getStore()
  if (fail) {
    const error = new Error('USE_TRANSACTION_HANDLE')
    fail(error)
    throw error
  }
}

export function commandGuard() {
  let open = true
  let pending = 0
  let failure: { cause: unknown } | undefined
  function fail(cause: unknown) {
    failure ??= { cause }
  }
  function check() {
    assert(open, 'TRANSACTION_CLOSED')
    if (failure) throw failure.cause
  }
  function sync<T>(action: () => T): T {
    check()
    try {
      return action()
    } catch (error) {
      fail(error)
      throw error
    }
  }
  function step<A extends unknown[], R>(action: (...args: A) => Promise<R>) {
    return (...args: A): Promise<R> => {
      const task = (async () => {
        check()
        pending++
        try {
          return await action(...args)
        } catch (error) {
          fail(error)
          throw error
        } finally {
          pending--
        }
      })()
      // Unawaited failures are surfaced by run(), not by a process rejection.
      task.catch(() => {})
      return task
    }
  }
  return {
    sync, step,
    async run<T>(action: () => Promise<T>) {
      try {
        const value = await current.run(fail, action)
        check()
        assert(!pending, 'COMMAND_PENDING')
        return value
      } finally {
        open = false
      }
    },
  }
}
