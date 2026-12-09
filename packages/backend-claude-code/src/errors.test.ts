import type { RunEvent } from '@crew/contracts'
import { describe, expect, test } from 'vitest'
import { parseFixture } from '../test/fixtures.ts'
import { classifyExit, classifyResult, resetTime, type ErrorSignals } from './errors.ts'

function failure(events: RunEvent[]) {
  return events.find((event) => event.type === 'failed')
}

const none: ErrorSignals = { assistantError: null, planLimit: null }

describe('fixture errors', () => {
  test('the authentication fixture gives login_expired', () => {
    expect(failure(parseFixture('auth-failure'))).toEqual({
      type: 'failed',
      error_class: 'login_expired',
      retry_at: null,
    })
  })

  test('the usage-limit fixture gives plan_limit with its reset time', () => {
    expect(failure(parseFixture('usage-limit'))).toEqual({
      type: 'failed',
      error_class: 'plan_limit',
      retry_at: '2025-12-10T21:00:00.000Z',
    })
  })

  test('the provider error fixture gives provider_error', () => {
    expect(failure(parseFixture('provider-error'))).toEqual({
      type: 'failed',
      error_class: 'provider_error',
      retry_at: null,
    })
  })

  test('the successful fixture has no failure', () => {
    expect(failure(parseFixture('success'))).toBeUndefined()
  })
})

describe('classification from structured fields', () => {
  test('a plan limit without a reset time keeps retry_at null', () => {
    expect(classifyResult({ is_error: true }, { assistantError: 'rate_limit', planLimit: { resetsAt: null } })).toEqual(
      {
        error_class: 'plan_limit',
        retry_at: null,
      },
    )
  })

  test('a rate limit without a rejected plan limit stays rate_limit', () => {
    expect(classifyResult({ is_error: true }, { assistantError: 'rate_limit', planLimit: null }).error_class).toBe(
      'rate_limit',
    )
  })

  test('assistant error kinds map to their classes', () => {
    const cases: [string, string][] = [
      ['authentication_failed', 'login_expired'],
      ['billing_error', 'plan_limit'],
      ['invalid_request', 'malformed_request'],
      ['server_error', 'provider_error'],
      ['unknown', 'provider_error'],
    ]
    for (const [assistantError, errorClass] of cases) {
      expect(classifyResult({ is_error: true }, { assistantError, planLimit: null }).error_class).toBe(errorClass)
    }
  })

  test('the HTTP status classifies when no assistant error was seen', () => {
    const cases: [number, string][] = [
      [401, 'login_expired'],
      [403, 'login_expired'],
      [429, 'rate_limit'],
      [400, 'malformed_request'],
      [500, 'provider_error'],
      [529, 'provider_error'],
    ]
    for (const [status, errorClass] of cases) {
      expect(classifyResult({ is_error: true, api_error_status: status }, none).error_class).toBe(errorClass)
    }
  })

  test('the turn limit gives budget_exceeded and an unexplained error gives provider_error', () => {
    expect(classifyResult({ subtype: 'error_max_turns', is_error: true }, none).error_class).toBe('budget_exceeded')
    expect(classifyResult({ subtype: 'error_during_execution', is_error: true }, none).error_class).toBe(
      'provider_error',
    )
  })

  test('an exit without a result uses the signals seen before it', () => {
    expect(
      classifyExit({ code: 1, signal: null }, { assistantError: 'authentication_failed', planLimit: null }),
    ).toEqual({
      error_class: 'login_expired',
      retry_at: null,
    })
    expect(classifyExit({ code: null, signal: 'SIGKILL' }, none).error_class).toBe('process_lost')
    expect(classifyExit({ code: 130, signal: null, stoppedBy: 'interrupt' }, none).error_class).toBe('interrupted')
  })

  test('a reset time must be a positive number of seconds', () => {
    expect(resetTime(0)).toBeNull()
    expect(resetTime('1765400400')).toBeNull()
    expect(resetTime(Number.NaN)).toBeNull()
    expect(resetTime(1765400400)).toBe('2025-12-10T21:00:00.000Z')
  })
})
