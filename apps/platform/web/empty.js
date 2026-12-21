// Which dashboard message a member with no apps sees (privacy notice v1.1,
// part E). Only the member's role names decide it (guardrail MEM-06):
//   no role yet          -> "e1": the account waits for IT (MEM-14)
//   a role, but no apps  -> "e2"
// Anything else (no role list from the SSO) -> null: show an error, never
// guess, so a verified member is not told the account may be deleted.

export function emptyMessage(roles) {
  if (!Array.isArray(roles) || !roles.every((r) => typeof r === 'string')) return null;
  return roles.length === 0 ? 'e1' : 'e2';
}
