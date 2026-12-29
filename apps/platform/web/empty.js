// Which dashboard message a member with no apps sees (privacy notice v1.12,
// part E). Only the member's role names decide it (guardrail MEM-06):
//   no role yet          -> "e1": the account waits for IT (MEM-14)
//   a role, but no apps  -> "e2"
// Anything else (no role list from the SSO) -> null: show an error, never
// guess, so a verified member is not told the account may be deleted.

/** Whether E1 speaks to an alumni (status alumni, ijazah or transkrip). From
 * the browser's own note (STATUS_KEY in web/notice.js) and only for the
 * member it belongs to; anything else reads as a student. Wording only. */
export function waitsAsAlumni(stored, memberId) {
  return typeof memberId === 'string' && memberId !== '' && stored === `${memberId}:alumni`;
}

export function emptyMessage(roles) {
  if (!Array.isArray(roles) || !roles.every((r) => typeof r === 'string')) return null;
  return roles.length === 0 ? 'e1' : 'e2';
}
