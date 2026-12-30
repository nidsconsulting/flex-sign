import { describe, expect, it } from 'vitest';
import {
  allowedTransitions,
  assertTransition,
  canTransition,
  InvalidStateTransitionError,
} from '../src/common/utils/request-state-machine';

describe('signature request state machine', () => {
  it('allows the happy path', () => {
    expect(canTransition('draft', 'ready')).toBe(true);
    expect(canTransition('ready', 'sent')).toBe(true);
    expect(canTransition('sent', 'in_progress')).toBe(true);
    expect(canTransition('in_progress', 'finalizing')).toBe(true);
    expect(canTransition('finalizing', 'completed')).toBe(true);
  });

  it('allows terminal side paths', () => {
    expect(canTransition('sent', 'declined')).toBe(true);
    expect(canTransition('sent', 'expired')).toBe(true);
    expect(canTransition('sent', 'cancelled')).toBe(true);
    expect(canTransition('in_progress', 'declined')).toBe(true);
    expect(canTransition('draft', 'cancelled')).toBe(true);
  });

  it('allows retry after finalization_failed', () => {
    expect(canTransition('finalization_failed', 'finalizing')).toBe(true);
    expect(canTransition('finalizing', 'finalization_failed')).toBe(true);
    expect(canTransition('finalization_failed', 'cancelled')).toBe(true);
  });

  it('rejects illegal transitions', () => {
    expect(canTransition('draft', 'completed')).toBe(false);
    expect(canTransition('completed', 'sent')).toBe(false);
    expect(canTransition('cancelled', 'ready')).toBe(false);
    expect(() => assertTransition('draft', 'sent')).toThrow(
      InvalidStateTransitionError,
    );
  });

  it('exposes allowedTransitions', () => {
    expect(allowedTransitions('finalizing')).toEqual([
      'completed',
      'finalization_failed',
    ]);
    expect(allowedTransitions('completed')).toEqual([]);
  });
});
