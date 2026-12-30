export type SignatureRequestStatus =
  | 'draft'
  | 'ready'
  | 'sent'
  | 'in_progress'
  | 'finalizing'
  | 'completed'
  | 'declined'
  | 'expired'
  | 'cancelled'
  | 'finalization_failed';

const TRANSITIONS: Record<SignatureRequestStatus, readonly SignatureRequestStatus[]> = {
  draft: ['ready', 'cancelled'],
  ready: ['sent', 'cancelled'],
  sent: ['in_progress', 'declined', 'expired', 'cancelled'],
  in_progress: ['finalizing', 'declined', 'expired', 'cancelled'],
  finalizing: ['completed', 'finalization_failed'],
  finalization_failed: ['finalizing', 'cancelled'],
  completed: [],
  declined: [],
  expired: [],
  cancelled: [],
};

export class InvalidStateTransitionError extends Error {
  constructor(
    public readonly from: SignatureRequestStatus,
    public readonly to: SignatureRequestStatus,
  ) {
    super(`Invalid signature request transition: ${from} -> ${to}`);
    this.name = 'InvalidStateTransitionError';
  }
}

export function canTransition(
  from: SignatureRequestStatus,
  to: SignatureRequestStatus,
): boolean {
  return (TRANSITIONS[from] ?? []).includes(to);
}

export function assertTransition(
  from: SignatureRequestStatus,
  to: SignatureRequestStatus,
): void {
  if (!canTransition(from, to)) {
    throw new InvalidStateTransitionError(from, to);
  }
}

export function allowedTransitions(
  from: SignatureRequestStatus,
): readonly SignatureRequestStatus[] {
  return TRANSITIONS[from] ?? [];
}
