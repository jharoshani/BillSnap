import {
  getCurrentUser,
  isCloudMode,
  onPasswordRecovery,
  resetPasswordWithRecoveryCode,
  sendPasswordResetEmail,
  signInWithEmail,
  signInWithUsername,
  signUpWithEmail,
  signUpWithUsername,
  updatePasswordFromRecovery
} from "./auth.js";
import { setActiveLedgerId } from "./storage.js";
import { initPointerGlow, initTheme, showToast, toggleTheme } from "./ui.js";
import { attachUsernameSuggestions } from "./username-suggestions.js";
import { attachPasswordToggle } from "./password-toggle.js";

initTheme();
initPointerGlow();
document.querySelectorAll("[data-theme-toggle]").forEach((button) => button.addEventListener("click", toggleTheme));

const params = new URLSearchParams(window.location.search);
const nextTarget = params.get("next");
const isResetMode = params.get("mode") === "reset";

function safeNextUrl() {
  if (nextTarget === "history.html") return "./history.html";
  return "./home.html";
}

const cloud = isCloudMode();
const modeBadge = document.querySelector("#authModeBadge");
const modeText = document.querySelector("#authModeText");
const footnote = document.querySelector("#authFootnote");
const authForm = document.querySelector("#authForm");
const authSwitchRow = document.querySelector("#authSwitchRow");
const authSwitchPrompt = document.querySelector("#authSwitchPrompt");
const authSwitchButton = document.querySelector("#authSwitchButton");
const tabsContainer = document.querySelector(".auth-tabs");
const tabButtons = [...document.querySelectorAll("[data-auth-tab]")];

const AUTH_TABS = ["username", "email"];
let activeTab = "username";
let intent = "signin"; // "signin" | "signup" | "forgot-email" | "forgot-username" | "set-new-password" | "show-recovery-code"
let pendingRecoveryCode = null;
let pendingRedirectUrl = null;
let recoveryMessage = "";
let passwordRecoveryEventSeen = false;
let passwordRecoveryListenerFailed = false;
let busy = false;

if (cloud) {
  modeBadge.classList.add("is-live");
  modeText.textContent = "Live Cloud Sync";
  footnote.textContent = "Real-time multi-device sync powered by Supabase.";
} else {
  modeBadge.classList.add("is-local");
  modeText.textContent = "Local Preview";
  footnote.innerHTML = 'Local preview data stays in this browser and is not secure cloud authentication. Add Supabase keys in <code>js/config.js</code> for live sync across devices.';
}

if (isResetMode && cloud) {
  onPasswordRecovery(() => {
    passwordRecoveryEventSeen = true;
    intent = "set-new-password";
    renderForm();
  }).catch(() => {
    passwordRecoveryListenerFailed = true;
    renderForm();
  });
}

if (isResetMode) {
  intent = "set-new-password";
} else {
  getCurrentUser().then(async (user) => {
    if (!user) return;
    setActiveLedgerId("all");
    window.location.replace(safeNextUrl());
  }).catch((error) => {
    showToast(error?.message || "Could not check the current session.", "error");
  });
}

function setTab(tab, resetView = true) {
  activeTab = tab;
  if (resetView && (intent === "forgot-email" || intent === "forgot-username" || intent === "set-new-password")) {
    intent = "signin";
  }
  tabsContainer.hidden = false;
  tabsContainer.style.setProperty("--tab-index", String(Math.max(0, AUTH_TABS.indexOf(tab))));
  tabButtons.forEach((btn) => {
    const isActive = btn.dataset.authTab === tab;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
  });
  renderForm();
}

async function copyCode(code) {
  try {
    await navigator.clipboard.writeText(code);
    showToast("Recovery code copied.");
  } catch {
    const temp = document.createElement("textarea");
    temp.value = code;
    temp.style.position = "fixed";
    temp.style.opacity = "0";
    document.body.appendChild(temp);
    temp.select();
    document.execCommand("copy");
    temp.remove();
    showToast("Recovery code copied.");
  }
}

function showRecoveryCodeStep(code, message, redirectUrl = null) {
  pendingRecoveryCode = code;
  recoveryMessage = message;
  pendingRedirectUrl = redirectUrl;
  intent = "show-recovery-code";
  renderForm();
}

function renderForm() {
  if (intent === "show-recovery-code") {
    tabsContainer.hidden = true;
    authSwitchRow.hidden = true;
    authForm.innerHTML = `
      <div class="recovery-card is-entering">
        <strong>${pendingRecoveryCode ? "Save your one-time recovery code" : "Recovery code unavailable"}</strong>
        <p class="auth-hint" style="text-align:left;margin:4px 0 10px">${recoveryMessage}</p>
        ${pendingRecoveryCode ? `
          <div class="recovery-code-row">
            <code class="recovery-code-value">${pendingRecoveryCode}</code>
            <button type="button" class="secondary-button" data-copy-recovery>Copy</button>
          </div>
          <label class="recovery-confirm">
            <input type="checkbox" id="recoveryConfirmCheck" />
            <span>I have saved this code somewhere safe.</span>
          </label>
        ` : ""}
      </div>
      <button class="primary-button auth-submit" type="button" id="recoveryContinueBtn" ${pendingRecoveryCode ? "disabled" : ""}>
        ${pendingRedirectUrl ? "Continue to BillSnap" : "Back to Sign in"}
      </button>
    `;
    const copyBtn = authForm.querySelector("[data-copy-recovery]");
    const confirmCheck = authForm.querySelector("#recoveryConfirmCheck");
    const continueBtn = authForm.querySelector("#recoveryContinueBtn");

    copyBtn?.addEventListener("click", () => copyCode(pendingRecoveryCode));
    confirmCheck?.addEventListener("change", () => {
      continueBtn.disabled = !confirmCheck.checked;
    });
    continueBtn?.addEventListener("click", () => {
      if (pendingRedirectUrl) {
        window.location.replace(pendingRedirectUrl);
      } else {
        tabsContainer.hidden = false;
        intent = "signin";
        renderForm();
      }
    });
    return;
  }

  if (intent === "set-new-password") {
    tabsContainer.hidden = true;
    authSwitchRow.hidden = false;
    authSwitchPrompt.textContent = "Remembered it?";
    authSwitchButton.textContent = "Back to sign in";
    authForm.innerHTML = `
      <div class="field is-entering">
        <label for="newPasswordInput">New password</label>
        <div class="password-input-wrap">
          <input id="newPasswordInput" name="password" type="password" maxlength="128" minlength="6" placeholder="Minimum 6 characters" autocomplete="new-password" required />
          <button class="password-toggle" type="button" data-password-toggle aria-label="Show password" aria-controls="newPasswordInput" aria-pressed="false"></button>
        </div>
      </div>
      <div class="field is-entering">
        <label for="confirmNewPasswordInput">Confirm new password</label>
        <div class="password-input-wrap">
          <input id="confirmNewPasswordInput" name="passwordConfirm" type="password" maxlength="128" minlength="6" placeholder="Re-enter your new password" autocomplete="new-password" required />
          <button class="password-toggle" type="button" data-password-toggle aria-label="Show password" aria-controls="confirmNewPasswordInput" aria-pressed="false"></button>
        </div>
      </div>
      <div class="auth-error" id="authError" aria-live="polite"></div>
      <button class="primary-button auth-submit" type="submit" id="authSubmit">Update password</button>
    `;
    authForm.querySelectorAll(".password-input-wrap").forEach(attachPasswordToggle);
    if (passwordRecoveryListenerFailed) {
      authForm.querySelector("#authError").textContent = "Could not verify the reset link. Request a new password reset email.";
    }
    return;
  }

  if (intent === "forgot-email") {
    tabsContainer.hidden = false;
    authSwitchRow.hidden = false;
    authSwitchPrompt.textContent = "Remembered your password?";
    authSwitchButton.textContent = "Sign in";
    authForm.innerHTML = `
      <div class="field is-entering">
        <label for="resetEmailInput">Account email</label>
        <input id="resetEmailInput" name="email" type="email" placeholder="you@outlook.com" autocomplete="email" required />
        <span class="bill-meta">We'll send a one-time password reset link to this email.</span>
      </div>
      <div class="auth-error" id="authError" aria-live="polite"></div>
      <div class="auth-success" id="authSuccess" aria-live="polite"></div>
      <button class="primary-button auth-submit" type="submit" id="authSubmit">Send reset link</button>
    `;
    return;
  }

  if (intent === "forgot-username") {
    tabsContainer.hidden = false;
    authSwitchRow.hidden = false;
    authSwitchPrompt.textContent = "Remembered your password?";
    authSwitchButton.textContent = "Sign in";
    authForm.innerHTML = `
      <div class="field is-entering">
        <label for="recoverUsernameInput">Username</label>
        <input id="recoverUsernameInput" name="username" type="text" maxlength="32" placeholder="david/189" autocomplete="username" required />
      </div>
      <div class="field is-entering">
        <label for="recoverCodeInput">One-time recovery code</label>
        <input id="recoverCodeInput" name="recoveryCode" type="text" maxlength="24" placeholder="REC-XXXX-XXXX-XXXX" autocomplete="off" style="text-transform:uppercase;letter-spacing:.08em" required />
      </div>
      <div class="field is-entering">
        <label for="recoverPasswordInput">New password</label>
        <div class="password-input-wrap">
          <input id="recoverPasswordInput" name="newPassword" type="password" maxlength="128" minlength="6" placeholder="Minimum 6 characters" autocomplete="new-password" required />
          <button class="password-toggle" type="button" data-password-toggle aria-label="Show password" aria-controls="recoverPasswordInput" aria-pressed="false"></button>
        </div>
      </div>
      <div class="field is-entering">
        <label for="confirmRecoverPasswordInput">Confirm new password</label>
        <div class="password-input-wrap">
          <input id="confirmRecoverPasswordInput" name="newPasswordConfirm" type="password" maxlength="128" minlength="6" placeholder="Re-enter your new password" autocomplete="new-password" required />
          <button class="password-toggle" type="button" data-password-toggle aria-label="Show password" aria-controls="confirmRecoverPasswordInput" aria-pressed="false"></button>
        </div>
      </div>
      <div class="auth-error" id="authError" aria-live="polite"></div>
      <button class="primary-button auth-submit" type="submit" id="authSubmit">Reset password</button>
      <p class="auth-hint">After resetting, you'll receive a brand-new recovery code.</p>
    `;
    authForm.querySelectorAll(".password-input-wrap").forEach(attachPasswordToggle);
    return;
  }

  tabsContainer.hidden = false;

  if (activeTab === "username") {
    authSwitchRow.hidden = false;
    authSwitchPrompt.textContent = intent === "signin" ? "New to BillSnap?" : "Already have an account?";
    authSwitchButton.textContent = intent === "signin" ? "Create account" : "Sign in";
    authForm.innerHTML = `
      <div class="field is-entering">
        <label for="usernameInput">${intent === "signup" ? "Unique username" : "Username"}</label>
        <input id="usernameInput" name="username" type="text" maxlength="32" placeholder="${intent === "signup" ? "David" : "david/189"}" autocomplete="username" required />
        ${intent === "signup" ? `
          <span class="bill-meta">Enter your name, then choose a unique option such as David/189.</span>
          <div class="username-suggestions" id="usernameSuggestions" aria-live="polite"></div>
        ` : ""}
      </div>
      <div class="field is-entering">
        <div class="label-row">
          <label for="passwordInput">Password</label>
          ${intent === "signin" ? '<button type="button" class="text-link-button subtle-link" data-open-forgot="username">Forgot password?</button>' : ""}
        </div>
        <div class="password-input-wrap">
          <input id="passwordInput" name="password" type="password" maxlength="128" minlength="6" placeholder="Minimum 6 characters" autocomplete="${intent === "signin" ? "current-password" : "new-password"}" required />
          <button class="password-toggle" type="button" data-password-toggle aria-label="Show password" aria-controls="passwordInput" aria-pressed="false"></button>
        </div>
      </div>
      <div class="auth-error" id="authError" aria-live="polite"></div>
      <button class="primary-button auth-submit" type="submit" id="authSubmit">
        ${intent === "signin" ? "Sign in" : "Create account"}
      </button>
    `;
    if (intent === "signup") {
      attachUsernameSuggestions(
        authForm.querySelector("#usernameInput"),
        authForm.querySelector("#usernameSuggestions")
      );
    }
    attachPasswordToggle(authForm.querySelector(".password-input-wrap"));
    authForm.querySelector("[data-open-forgot='username']")?.addEventListener("click", () => {
      intent = "forgot-username";
      renderForm();
    });
  } else if (activeTab === "email") {
    authSwitchRow.hidden = false;
    authSwitchPrompt.textContent = intent === "signin" ? "New to BillSnap?" : "Already have an account?";
    authSwitchButton.textContent = intent === "signin" ? "Create account" : "Sign in";
    authForm.innerHTML = `
      ${intent === "signup" ? `
        <div class="field is-entering">
          <label for="displayNameInput">Unique username</label>
          <input id="displayNameInput" name="displayName" type="text" maxlength="32" placeholder="David" autocomplete="nickname" required />
          <span class="bill-meta">Choose an available option such as David/189.</span>
          <div class="username-suggestions" id="emailUsernameSuggestions" aria-live="polite"></div>
        </div>
      ` : ""}
      <div class="field is-entering">
        <label for="emailInput">Email address</label>
        <input id="emailInput" name="email" type="email" placeholder="you@outlook.com" autocomplete="email" required />
      </div>
      <div class="field is-entering">
        <div class="label-row">
          <label for="passwordInput">Password</label>
          ${intent === "signin" ? '<button type="button" class="text-link-button subtle-link" data-open-forgot="email">Forgot password?</button>' : ""}
        </div>
        <div class="password-input-wrap">
          <input id="passwordInput" name="password" type="password" maxlength="128" minlength="6" placeholder="Minimum 6 characters" autocomplete="${intent === "signin" ? "current-password" : "new-password"}" required />
          <button class="password-toggle" type="button" data-password-toggle aria-label="Show password" aria-controls="passwordInput" aria-pressed="false"></button>
        </div>
      </div>
      <div class="auth-error" id="authError" aria-live="polite"></div>
      <button class="primary-button auth-submit" type="submit" id="authSubmit">
        ${intent === "signin" ? "Sign in" : "Create account"}
      </button>
    `;
    if (intent === "signup") {
      attachUsernameSuggestions(
        authForm.querySelector("#displayNameInput"),
        authForm.querySelector("#emailUsernameSuggestions")
      );
    }
    attachPasswordToggle(authForm.querySelector(".password-input-wrap"));
    authForm.querySelector("[data-open-forgot='email']")?.addEventListener("click", () => {
      intent = "forgot-email";
      renderForm();
    });
  }
}

tabButtons.forEach((button) => {
  button.addEventListener("click", () => setTab(button.dataset.authTab));
});

authSwitchButton.addEventListener("click", () => {
  if (intent === "forgot-email" || intent === "forgot-username" || intent === "set-new-password") {
    intent = "signin";
    tabsContainer.hidden = false;
  } else {
    intent = intent === "signin" ? "signup" : "signin";
  }
  renderForm();
});

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;
  busy = true;

  const submitBtn = authForm.querySelector("#authSubmit");
  const errorEl = authForm.querySelector("#authError");
  const successEl = authForm.querySelector("#authSuccess");
  const originalLabel = submitBtn?.textContent;
  if (errorEl) errorEl.textContent = "";
  if (successEl) successEl.textContent = "";
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Please wait…";
  }

  try {
    if (intent === "forgot-email") {
      await sendPasswordResetEmail(authForm.elements.email.value);
      if (successEl) {
        successEl.textContent = "Reset link sent! Check your inbox and spam folder.";
      }
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "Resend reset link";
      }
      busy = false;
      return;
    }

    if (intent === "forgot-username") {
      if (authForm.elements.newPassword.value !== authForm.elements.newPasswordConfirm.value) {
        throw new Error("The new passwords do not match.");
      }
      const { recoveryCode } = await resetPasswordWithRecoveryCode(
        authForm.elements.username.value,
        authForm.elements.recoveryCode.value,
        authForm.elements.newPassword.value
      );
      busy = false;
      if (recoveryCode) {
        showRecoveryCodeStep(
          recoveryCode,
          "Your password was reset! Your old code is now invalid — save this new one-time code for future resets.",
          null
        );
      } else {
        showRecoveryCodeStep(
          null,
          "Your password was reset. Sign in, then create a new recovery code from the account menu.",
          null
        );
      }
      return;
    }

    if (intent === "set-new-password") {
      if (!passwordRecoveryEventSeen) {
        throw new Error("Open the password reset link from your email. It may have expired; request a new link if needed.");
      }
      if (authForm.elements.password.value !== authForm.elements.passwordConfirm.value) {
        throw new Error("The new passwords do not match.");
      }
      await updatePasswordFromRecovery(authForm.elements.password.value);
      showToast("Password updated.");
      window.location.replace(safeNextUrl());
      return;
    }

    let user;
    if (activeTab === "username") {
      const username = authForm.elements.username.value;
      const password = authForm.elements.password.value;
      user = intent === "signin"
        ? await signInWithUsername(username, password)
        : await signUpWithUsername(username, password);
    } else if (activeTab === "email") {
      const email = authForm.elements.email.value;
      const password = authForm.elements.password.value;
      const displayName = authForm.elements.displayName?.value || "";
      user = intent === "signin"
        ? await signInWithEmail(email, password)
        : await signUpWithEmail(email, password, displayName);
    }

    setActiveLedgerId("all");

    if (user.recoveryCode || user.recoveryCodeUnavailable) {
      busy = false;
      showRecoveryCodeStep(
        user.recoveryCode || null,
        user.recoveryCode
          ? "Username accounts have no email reset. Keep this code safe — you can use it once if you ever forget your password."
          : "Your account is ready, but recovery-code setup is unavailable. Continue to BillSnap, then use Account → Generate recovery code after the recovery service is available.",
        safeNextUrl()
      );
      return;
    }

    window.location.replace(safeNextUrl());
  } catch (error) {
    if (errorEl) errorEl.textContent = error?.message || "Something went wrong.";
    else showToast(error?.message || "Something went wrong.", "error");
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = originalLabel;
    }
    busy = false;
  }
});

setTab(activeTab, false);
