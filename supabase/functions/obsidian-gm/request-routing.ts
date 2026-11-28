/**
 * Campaign opening is a lifecycle operation, not a player action.
 * Only a structured GAME_TURN request explicitly marked OPENING may bypass
 * the pending-action lock.
 */
export function isCampaignOpeningRequest(input: unknown): boolean {
  return input !== null &&
    typeof input === "object" &&
    !Array.isArray(input) &&
    (input as Record<string, unknown>).mode === "OPENING";
}
