/**
 * BullMQ job names in one place, so producers (services) and the worker registry
 * never drift apart and the worker doesn't have to import whole service modules.
 */
export const JOB = {
  sendEmail: "send",
  revalidateWebsite: "website",
  finalizeDeactivation: "finalize-deactivation",
  liftSuspension: "lift-suspension",
  deleteFile: "delete-file",
  outboxDispatch: "dispatch",
  /** Expires unanswered / unpaid offers and releases their payment holds. */
  offerExpire: "offer-expire",
  /** Auto-approves submitted orders past their review window and auto-completes old approved orders. */
  orderSweep: "order-sweep",
  /** Retries failed creator payouts and recovers stuck ones (never sends a held payout). */
  payoutSweep: "payout-sweep",
  /** Daily (US time zone): sends creator payouts whose hold period is over. */
  payoutRelease: "payout-release",
} as const;
