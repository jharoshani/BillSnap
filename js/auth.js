import { USERNAME_EMAIL_DOMAIN } from "./config.js";
import { getSupabase, isCloudEnabled } from "./supabase.js";

const LOCAL_USERS_KEY = "billsnap_local_users_v1";
const LOCAL_SESSION_KEY = "billsnap_local_session_v1";
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function normalizeRecoveryCode(raw) {
  return String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function generateRecoveryCode() {
  const bytes = new Uint8Array(12);
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error("Secure random code generation is unavailable in this browser.");
  }
  globalThis.crypto.getRandomValues(bytes);
  const chars = [...bytes].map((b) => RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length]).join("");
  return `REC-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

export function isCloudMode() {
  return isCloudEnabled();
}

function getLocalUsernames() {
  const usernames = new Set(readLocalUsers().map((user) => user.username).filter(Boolean));
  const profiles = JSON.parse(localStorage.getItem("billsnap_local_profiles_v1") || "{}");
  if (!profiles || Array.isArray(profiles) || typeof profiles !== "object") {
    throw new Error("Local profile data is invalid. Clear this browser's BillSnap data and try again.");
  }
  Object.values(profiles).forEach((profile) => {
    if (profile.username) usernames.add(normalizeUsername(profile.username));
  });
  return usernames;
}

export function normalizeUsername(raw) {
  return String(raw || "").trim().toLocaleLowerCase();
}

export function validateUsername(raw) {
  const username = normalizeUsername(raw);
  if (!username) return "Enter a username.";
  if (username.length < 3 || username.length > 32) return "Username must be 3–32 characters.";
  if (!/^[a-z0-9._-]+(?:\/\d{3,5})?$/.test(username)) {
    return "Use letters, numbers, dot, underscore, or hyphen, with an optional /3–5 digit suffix.";
  }
  return "";
}

function isUniqueHandle(raw) {
  return /\/\d{3,5}$/.test(normalizeUsername(raw));
}

export function validateEmail(raw) {
  const email = String(raw || "").trim().toLocaleLowerCase();
  if (!email) return "Enter an email address.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "Enter a valid email address.";
  return "";
}

export function validatePassword(password) {
  if (!password || password.length < 6) return "Password must be at least 6 characters.";
  if (password.length > 128) return "Password must be 128 characters or fewer.";
  return "";
}

export function usernameToEmail(raw) {
  const encoded = [...new TextEncoder().encode(normalizeUsername(raw))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `${encoded}@usernames.${USERNAME_EMAIL_DOMAIN}`;
}

function legacyUsernameEmail(username) {
  return `${username}@${USERNAME_EMAIL_DOMAIN}`;
}

function isSyntheticUsernameEmail(email) {
  return email?.endsWith(`@${USERNAME_EMAIL_DOMAIN}`) ||
    email?.endsWith(`@usernames.${USERNAME_EMAIL_DOMAIN}`);
}

export async function isUsernameAvailable(rawUsername) {
  const validationError = validateUsername(rawUsername);
  if (validationError) throw new Error(validationError);

  const username = normalizeUsername(rawUsername);
  if (!isCloudEnabled()) {
    return !getLocalUsernames().has(username);
  }

  const supabase = await getSupabase();
  const { data, error } = await supabase.rpc("is_username_available", {
    p_username: username
  });
  if (error) throw new Error(error.message);
  return Boolean(data);
}

export async function suggestUniqueUsernames(rawName, limit = 3) {
  const displayBase = String(rawName || "")
    .trim()
    .replace(/\/\d{3,5}$/, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "");
  const base = normalizeUsername(displayBase);
  if (!base || base.length > 26 || !/^[a-z0-9._-]+$/.test(base)) return [];

  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    const { data, error } = await supabase.rpc("suggest_usernames", {
      p_base: base,
      p_limit: limit
    });
    if (error) throw new Error(error.message);
    return (Array.isArray(data) ? data : []).map((candidate) => {
      const suffix = candidate.split("/").at(-1);
      return `${displayBase}/${suffix}`;
    });
  }

  const existing = getLocalUsernames();
  const suggestions = new Set();
  for (let attempt = 0; suggestions.size < limit && attempt < 100; attempt += 1) {
    const suffixLength = [3, 5, 4][attempt % 3];
    const suffix = String(Math.floor(Math.random() * (10 ** suffixLength))).padStart(suffixLength, "0");
    const candidate = `${base}/${suffix}`;
    if (!existing.has(candidate)) suggestions.add(`${displayBase}/${suffix}`);
  }
  return [...suggestions];
}

function makeLocalId(prefix = "usr") {
  return globalThis.crypto?.randomUUID?.() || `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function hashLocalPassword(password, salt) {
  if (globalThis.crypto?.subtle) {
    const data = new TextEncoder().encode(`${salt}:${password}`);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  throw new Error("Local sign-in requires a secure browser context. Open BillSnap on localhost or HTTPS.");
}

function readLocalUsers() {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_USERS_KEY) || "[]");
    if (!Array.isArray(parsed)) return [];
    let changed = false;
    parsed.forEach((user) => {
      if (user && typeof user === "object" && "isGuest" in user) {
        delete user.isGuest;
        changed = true;
      }
    });
    if (changed) saveLocalUsers(parsed);
    return parsed;
  } catch {
    return [];
  }
}

function saveLocalUsers(users) {
  localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(users));
}

function setLocalSession(user) {
  if (!user) localStorage.removeItem(LOCAL_SESSION_KEY);
  else localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(user));
}

function readLocalSession() {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_SESSION_KEY) || "null");
    if (!parsed || !parsed.id) return null;
    return parsed;
  } catch {
    return null;
  }
}

function mapSupabaseUser(user) {
  if (!user) return null;
  const meta = user.user_metadata || {};
  const username = meta.username || null;
  const email = user.email && !isSyntheticUsernameEmail(user.email) ? user.email : null;
  const displayName =
    meta.display_name ||
    username ||
    (email ? email.split("@")[0] : "") ||
    "Member";

  return {
    id: user.id,
    username,
    displayName,
    email,
    mode: "cloud"
  };
}

function friendlyAuthError(error) {
  const message = String(error?.message || error || "Authentication failed.");
  if (/profiles_username_ci_unique|duplicate key value.*username/i.test(message)) {
    return "That username was just taken. Choose one of the suggested options.";
  }
  if (/invalid login credentials/i.test(message)) return "Incorrect username/email or password.";
  if (/user already registered|already exists/i.test(message)) return "An account with that identifier already exists.";
  if (/email not confirmed/i.test(message)) return "Please confirm your email (or disable 'Confirm email' in Supabase Auth settings).";
  if (/rate limit/i.test(message)) return "Too many attempts. Please wait a moment and try again.";
  return message;
}

async function ensureCloudProfile(supabase, user) {
  if (!user) return;
  const { error } = await supabase.from("profiles").upsert({
    id: user.id,
    username: user.username ? normalizeUsername(user.username) : null,
    display_name: user.displayName || "Member"
  }, { onConflict: "id" });
  if (error) throw new Error(friendlyAuthError(error));
}

async function ensureCloudUsername(supabase, authUser) {
  const mapped = mapSupabaseUser(authUser);
  if (mapped.username) return mapped;

  const base = mapped.displayName || mapped.email?.split("@")[0] || "Member";
  const [username] = await suggestUniqueUsernames(base, 1);
  if (!username) throw new Error("Could not generate a unique username for this account.");

  const { data, error } = await supabase.auth.updateUser({
    data: { username, display_name: username }
  });
  if (error) throw new Error(friendlyAuthError(error));

  const updated = mapSupabaseUser(data.user);
  await ensureCloudProfile(supabase, updated);
  return updated;
}

async function ensureLocalUsername(user) {
  if (user.username) return user;
  const [username] = await suggestUniqueUsernames(user.displayName || "Member", 1);
  if (!username) throw new Error("Could not generate a unique username for this account.");

  const updated = { ...user, username, displayName: username };
  const users = readLocalUsers();
  const index = users.findIndex((record) => record.id === user.id);
  if (index >= 0) {
    users[index] = { ...users[index], username, displayName: username };
    saveLocalUsers(users);
  }
  setLocalSession(updated);
  return updated;
}

export async function getCurrentUser() {
  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    const { data, error } = await supabase.auth.getSession();
    if (error || !data?.session?.user) return null;
    if (data.session.user.is_anonymous) {
      const { error: signOutError } = await supabase.auth.signOut();
      if (signOutError) throw new Error(friendlyAuthError(signOutError));
      return null;
    }
    return ensureCloudUsername(supabase, data.session.user);
  }
  const user = readLocalSession();
  if (!user) return null;
  if (!readLocalUsers().some((record) => record.id === user.id)) {
    setLocalSession(null);
    return null;
  }
  return ensureLocalUsername(user);
}

export async function requireAuth() {
  const user = await getCurrentUser();
  if (!user) {
    const next = encodeURIComponent(window.location.pathname.split("/").pop() || "home.html");
    window.location.replace(`./index.html?next=${next}`);
    return null;
  }
  return user;
}

export async function signUpWithUsername(rawUsername, password) {
  const userErr = validateUsername(rawUsername);
  if (userErr) throw new Error(userErr);
  const passErr = validatePassword(password);
  if (passErr) throw new Error(passErr);

  const username = normalizeUsername(rawUsername);
  const displayName = String(rawUsername).trim();
  if (!isUniqueHandle(username)) {
    throw new Error("Choose one of the suggested unique usernames, such as David/189.");
  }
  if (!(await isUsernameAvailable(username))) {
    throw new Error("That username is already taken. Choose one of the suggested options.");
  }

  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    const { data, error } = await supabase.auth.signUp({
      email: usernameToEmail(username),
      password,
      options: {
        data: { username: displayName, display_name: displayName }
      }
    });
    if (error) throw new Error(friendlyAuthError(error));
    if (!data?.session) {
      throw new Error("Account created, but email confirmation is ON in Supabase. Turn off 'Confirm email' for instant Username login.");
    }
    const mapped = mapSupabaseUser(data.user);
    await ensureCloudProfile(supabase, mapped);
    const recovery = await tryIssueCloudRecoveryCode(supabase);
    return { ...mapped, ...recovery };
  }

  const users = readLocalUsers();
  if (users.some((u) => u.username === username)) {
    throw new Error("That username is already taken.");
  }
  const salt = makeLocalId("salt");
  const passwordHash = await hashLocalPassword(password, salt);
  const recoveryCode = generateRecoveryCode();
  const recoverySalt = makeLocalId("rec");
  const recoveryHash = await hashLocalPassword(normalizeRecoveryCode(recoveryCode), recoverySalt);
  const userRecord = {
    id: makeLocalId("usr"),
    username,
    displayName,
    email: null,
    salt,
    passwordHash,
    recoverySalt,
    recoveryHash,
    mode: "local"
  };
  users.push(userRecord);
  saveLocalUsers(users);
  const publicUser = { id: userRecord.id, username, displayName, email: null, mode: "local" };
  setLocalSession(publicUser);
  return { ...publicUser, recoveryCode };
}

export async function signInWithUsername(rawUsername, password) {
  const userErr = validateUsername(rawUsername);
  if (userErr) throw new Error(userErr);
  if (!password) throw new Error("Enter your password.");

  const username = normalizeUsername(rawUsername);

  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    let result = await supabase.auth.signInWithPassword({
      email: usernameToEmail(username),
      password
    });
    if (result.error && !username.includes("/") && /invalid login credentials/i.test(result.error.message)) {
      result = await supabase.auth.signInWithPassword({
        email: legacyUsernameEmail(username),
        password
      });
    }
    const { data, error } = result;
    if (error) throw new Error(friendlyAuthError(error));
    const mapped = mapSupabaseUser(data.user);
    await ensureCloudProfile(supabase, mapped);
    return mapped;
  }

  const users = readLocalUsers();
  const found = users.find((u) => u.username === username);
  if (!found) throw new Error("Incorrect username or password.");
  const check = await hashLocalPassword(password, found.salt);
  if (check !== found.passwordHash) throw new Error("Incorrect username or password.");

  const publicUser = { id: found.id, username: found.username, displayName: found.displayName, email: null, mode: "local" };
  setLocalSession(publicUser);
  return publicUser;
}

export async function signUpWithEmail(rawEmail, password, displayName = "") {
  const emailErr = validateEmail(rawEmail);
  if (emailErr) throw new Error(emailErr);
  const passErr = validatePassword(password);
  if (passErr) throw new Error(passErr);

  const email = String(rawEmail).trim().toLocaleLowerCase();
  const label = String(displayName || "").trim();
  if (!isUniqueHandle(label)) {
    throw new Error("Choose one of the suggested unique usernames, such as David/189.");
  }
  const username = normalizeUsername(label);
  if (!(await isUsernameAvailable(username))) {
    throw new Error("That username is already taken. Choose one of the suggested options.");
  }

  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { username: label, display_name: label } }
    });
    if (error) throw new Error(friendlyAuthError(error));
    if (!data?.session) {
      throw new Error("Check your email to confirm your account, then sign in.");
    }
    const mapped = mapSupabaseUser(data.user);
    await ensureCloudProfile(supabase, mapped);
    return mapped;
  }

  const users = readLocalUsers();
  if (users.some((u) => u.email === email)) {
    throw new Error("An account with that email already exists.");
  }
  const salt = makeLocalId("salt");
  const passwordHash = await hashLocalPassword(password, salt);
  const userRecord = {
    id: makeLocalId("usr"),
    username,
    displayName: label,
    email,
    salt,
    passwordHash,
    mode: "local"
  };
  users.push(userRecord);
  saveLocalUsers(users);
  const publicUser = { id: userRecord.id, username, displayName: label, email, mode: "local" };
  setLocalSession(publicUser);
  return publicUser;
}

export async function signInWithEmail(rawEmail, password) {
  const emailErr = validateEmail(rawEmail);
  if (emailErr) throw new Error(emailErr);
  if (!password) throw new Error("Enter your password.");

  const email = String(rawEmail).trim().toLocaleLowerCase();

  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw new Error(friendlyAuthError(error));
    const mapped = await ensureCloudUsername(supabase, data.user);
    await ensureCloudProfile(supabase, mapped);
    return mapped;
  }

  const users = readLocalUsers();
  const found = users.find((u) => u.email === email);
  if (!found) throw new Error("Incorrect email or password.");
  const check = await hashLocalPassword(password, found.salt);
  if (check !== found.passwordHash) throw new Error("Incorrect email or password.");

  const publicUser = await ensureLocalUsername({ id: found.id, username: found.username, displayName: found.displayName, email: found.email, mode: "local" });
  setLocalSession(publicUser);
  return publicUser;
}

export async function signOut() {
  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    await supabase.auth.signOut();
  }
  setLocalSession(null);
  localStorage.removeItem("billsnap_active_ledger_v1");
  window.location.replace("./index.html");
}

// =============================================================================
// Password Reset, Change Password & One-Time Recovery Codes
// =============================================================================

async function tryIssueCloudRecoveryCode(supabase) {
  try {
    const { data, error } = await supabase.functions.invoke("recovery-code", {
      body: { action: "issue" }
    });
    if (error || !data?.recoveryCode) {
      return { recoveryCodeUnavailable: true };
    }
    return { recoveryCode: data.recoveryCode };
  } catch {
    return {
      recoveryCodeUnavailable: true
    };
  }
}

export async function rotateRecoveryCode() {
  const current = await getCurrentUser();
  if (!current || current.email || !current.username) {
    throw new Error("Recovery codes are available for Username accounts.");
  }

  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    const { data, error } = await supabase.functions.invoke("recovery-code", {
      body: { action: "issue" }
    });
    if (error || !data?.recoveryCode) {
      throw new Error("Could not reach the recovery service. Check its deployment and try again.");
    }
    return data.recoveryCode;
  }

  const users = readLocalUsers();
  const idx = users.findIndex((u) => u.id === current.id);
  if (idx < 0) throw new Error("Local account not found.");

  const recoveryCode = generateRecoveryCode();
  const recoverySalt = makeLocalId("rec");
  const recoveryHash = await hashLocalPassword(normalizeRecoveryCode(recoveryCode), recoverySalt);
  users[idx] = { ...users[idx], recoverySalt, recoveryHash };
  saveLocalUsers(users);
  return recoveryCode;
}

export async function resetPasswordWithRecoveryCode(rawUsername, rawCode, newPassword) {
  const userErr = validateUsername(rawUsername);
  if (userErr) throw new Error(userErr);
  const codeNorm = normalizeRecoveryCode(rawCode);
  if (!codeNorm || codeNorm.length < 8) throw new Error("Enter a valid recovery code.");
  const passErr = validatePassword(newPassword);
  if (passErr) throw new Error(passErr);

  const username = normalizeUsername(rawUsername);

  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    const { data, error } = await supabase.functions.invoke("recovery-code", {
      body: { action: "reset", username, recoveryCode: rawCode, newPassword }
    });
    if (error) {
      const status = error.context?.status;
      if (status === 400) {
        throw new Error("Invalid username or recovery code, or too many attempts. Try again later.");
      }
      throw new Error("Could not reach the recovery service. Try again later.");
    }
    if (data?.error) throw new Error(data.error);
    if (!data?.passwordReset) throw new Error("Invalid username or recovery code.");
    return {
      recoveryCode: data.recoveryCode || null,
      recoveryCodeUnavailable: Boolean(data.recoveryCodeUnavailable)
    };
  }

  const users = readLocalUsers();
  const idx = users.findIndex((u) => u.username === username);
  if (idx < 0 || !users[idx].recoverySalt || !users[idx].recoveryHash) {
    throw new Error("Invalid username or recovery code.");
  }

  const checkHash = await hashLocalPassword(codeNorm, users[idx].recoverySalt);
  if (checkHash !== users[idx].recoveryHash) {
    throw new Error("Invalid username or recovery code.");
  }

  const nextSalt = makeLocalId("salt");
  const nextPasswordHash = await hashLocalPassword(newPassword, nextSalt);
  const nextRecoveryCode = generateRecoveryCode();
  const nextRecoverySalt = makeLocalId("rec");
  const nextRecoveryHash = await hashLocalPassword(normalizeRecoveryCode(nextRecoveryCode), nextRecoverySalt);

  users[idx] = {
    ...users[idx],
    salt: nextSalt,
    passwordHash: nextPasswordHash,
    recoverySalt: nextRecoverySalt,
    recoveryHash: nextRecoveryHash
  };
  saveLocalUsers(users);
  return { recoveryCode: nextRecoveryCode };
}

export async function sendPasswordResetEmail(rawEmail) {
  const emailErr = validateEmail(rawEmail);
  if (emailErr) throw new Error(emailErr);
  const email = String(rawEmail).trim().toLocaleLowerCase();

  if (!isCloudEnabled()) {
    throw new Error("Email reset links require Supabase Cloud mode. Configure js/config.js first.");
  }

  const supabase = await getSupabase();
  const redirectTo = new URL("./index.html?mode=reset", window.location.href).toString();
  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
  if (error) throw new Error(friendlyAuthError(error));
  return true;
}

export async function changePassword(currentPassword, newPassword) {
  const passErr = validatePassword(newPassword);
  if (passErr) throw new Error(passErr);
  if (!currentPassword) throw new Error("Enter your current password.");

  const current = await getCurrentUser();
  if (!current) throw new Error("Sign in to change your password.");

  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    const email = current.email || usernameToEmail(current.username);
    const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
      email,
      password: currentPassword
    });
    if (authError) throw new Error("Your current password is incorrect.");
    if (authData.user?.id !== current.id) {
      throw new Error("Could not verify the current account.");
    }
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw new Error(friendlyAuthError(error));
    return true;
  }

  const users = readLocalUsers();
  const idx = users.findIndex((u) => u.id === current.id);
  if (idx < 0) throw new Error("Local account not found.");
  const currentHash = await hashLocalPassword(currentPassword, users[idx].salt);
  if (currentHash !== users[idx].passwordHash) {
    throw new Error("Your current password is incorrect.");
  }

  const nextSalt = makeLocalId("salt");
  const nextPasswordHash = await hashLocalPassword(newPassword, nextSalt);
  users[idx] = { ...users[idx], salt: nextSalt, passwordHash: nextPasswordHash };
  saveLocalUsers(users);
  return true;
}

export async function updatePasswordFromRecovery(newPassword) {
  const passErr = validatePassword(newPassword);
  if (passErr) throw new Error(passErr);
  if (!isCloudEnabled()) {
    throw new Error("Email reset links require Supabase Cloud mode.");
  }

  const supabase = await getSupabase();
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  const recoveryUser = sessionData?.session?.user;
  if (sessionError || !recoveryUser?.email) {
    throw new Error("This password reset link is invalid or expired. Request a new one.");
  }

  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw new Error(friendlyAuthError(error));
}

export async function onPasswordRecovery(callback) {
  if (!isCloudEnabled()) return () => {};
  const supabase = await getSupabase();
  const { data } = supabase.auth.onAuthStateChange((event) => {
    if (event === "PASSWORD_RECOVERY") callback();
  });
  return () => data?.subscription?.unsubscribe();
}
