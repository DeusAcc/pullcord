// Who a shift lead can call: real people only. Jira's assignable list also returns provisioning, integration and
// test accounts (bots, "OneAtlassian Bitbucket0", automation users): calling them would waste the minutes that matter.
const NOT_A_PERSON = /(^|[\s_.-])bot($|[\s_.\d-])|bitbucket|oneatlassian|integration|automation|\bsystem\b|service account|\btest(ing)?\d*\b|\bdemo\b|opsgenie|statuspage|trello|slack|microsoft teams/i;

export function isCallablePerson(u) {
  if (!u || u.active === false) return false;
  if (u.accountType && u.accountType !== 'atlassian') return false;
  return !NOT_A_PERSON.test(u.displayName || '') && !NOT_A_PERSON.test(u.emailAddress || '');
}
