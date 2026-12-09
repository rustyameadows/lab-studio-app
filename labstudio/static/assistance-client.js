// The ordinary Studio session survives reloads. A separate test window has isolated credentials.
function separate() {
  return new URLSearchParams(location.search).get("assistance-session") === "separate";
}
const storage = () => separate() ? sessionStorage : localStorage;
const credentialKey = () => separate() ? "lab-assistance-test-session" : "lab-assistance-session";

export function credentials() {
  try { return JSON.parse(storage().getItem(credentialKey())); } catch { return null; }
}
export function remember(value) {
  if (value) storage().setItem(credentialKey(), JSON.stringify(value));
  else storage().removeItem(credentialKey());
}
export function recovery(value) {
  const recoveryKey = credentialKey() + "-recovery";
  if (value === null) storage().removeItem(recoveryKey);
  else if (value) storage().setItem(recoveryKey, value);
  return storage().getItem(recoveryKey);
}
let underway;
export function refreshSession(expected) {
  async function rotate() {
    const session = credentials();
    if (!session || (expected && session.access_token !== expected)) return session;
    const res = await fetch("/api/v1/assistance/sessions/refresh", {
      method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({refresh_token:session.refresh_token})
    });
    if (res.status === 401) {
      if (credentials()?.refresh_token === session.refresh_token) remember(null);
      return credentials();
    }
    if (!res.ok) throw new Error("Could not refresh the local session. Try again.");
    const updated = await res.json();
    remember(updated);
    return updated;
  }
  if (!underway) {
    const task = navigator.locks ? navigator.locks.request(credentialKey(), rotate) : rotate();
    underway = task.finally(() => { underway = null; });
  }
  return underway;
}
