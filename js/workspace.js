import { changePassword, rotateRecoveryCode, signOut } from "./auth.js";
import {
  createSharedLedger,
  getLedgerMembers,
  leaveOrDeleteLedger
} from "./storage.js";
import { escapeHtml, showToast } from "./ui.js";
import { attachPasswordToggle } from "./password-toggle.js";

export function updateSyncBadge(status) {
  const pill = document.querySelector("#syncStatusPill");
  const text = document.querySelector("#syncStatusText");
  if (!pill || !text) return;
  pill.classList.remove("is-live", "is-local", "is-offline");
  if (status === "live") {
    pill.classList.add("is-live");
    text.textContent = "Live";
    pill.title = "Real-time cloud sync active";
  } else if (status === "local") {
    pill.classList.add("is-local");
    text.textContent = "Local";
    pill.title = "Local preview mode (syncs across browser tabs)";
  } else if (status === "offline") {
    pill.classList.add("is-offline");
    text.textContent = "Offline";
    pill.title = "Real-time connection closed";
  } else {
    text.textContent = "Syncing";
    pill.title = "Connecting to real-time sync…";
  }
}

export async function copyText(value, successMsg = "Copied!") {
  try {
    await navigator.clipboard.writeText(value);
    showToast(successMsg);
  } catch {
    const temp = document.createElement("textarea");
    temp.value = value;
    temp.style.position = "fixed";
    temp.style.opacity = "0";
    document.body.appendChild(temp);
    temp.select();
    document.execCommand("copy");
    temp.remove();
    showToast(successMsg);
  }
}

export function setupAccountMenu(user) {
  const button = document.querySelector("#userMenuButton");
  const menu = document.querySelector("#accountMenu");
  const accountModal = document.querySelector("#accountModal");
  const accountBody = document.querySelector("#accountModalBody");
  const accountTitle = document.querySelector("#accountModalTitle");
  if (!button || !menu) return;

  function render() {
    button.textContent = user.displayName;
    const identityLine = user.username
      ? `@${escapeHtml(user.username)}`
      : user.email
        ? escapeHtml(user.email)
        : "Account";

    menu.innerHTML = `
      <div class="account-menu-head">
        <strong>${escapeHtml(user.displayName)}</strong>
        <span>${identityLine}</span>
        <span class="account-mode-tag">${user.mode === "cloud" ? "Supabase Cloud" : "Local Preview"}</span>
      </div>
      <button type="button" class="account-menu-item" data-change-password>Change password</button>
      ${!user.email ? '<button type="button" class="account-menu-item" data-generate-recovery>Generate recovery code</button>' : ""}
      <button type="button" class="account-menu-item danger" data-sign-out>Sign out</button>
    `;

    menu.querySelector("[data-sign-out]")?.addEventListener("click", () => signOut());
    menu.querySelector("[data-change-password]")?.addEventListener("click", () => {
      menu.classList.remove("open");
      button.setAttribute("aria-expanded", "false");
      openPasswordModal();
    });
    menu.querySelector("[data-generate-recovery]")?.addEventListener("click", () => {
      menu.classList.remove("open");
      button.setAttribute("aria-expanded", "false");
      openRecoveryCodeModal();
    });
  }

  function closeAccountModal() {
    accountModal?.classList.remove("open");
    document.body.style.overflow = "";
  }

  function showRecoveryCodeInModal(code, message) {
    if (!accountModal || !accountBody) return;
    if (accountTitle) accountTitle.textContent = "Save Recovery Code";
    accountBody.innerHTML = `
      <div class="recovery-card">
        <strong>Keep this code somewhere safe</strong>
        <p class="auth-hint" style="text-align:left;margin:4px 0 10px">${message}</p>
        <div class="recovery-code-row">
          <code class="recovery-code-value">${escapeHtml(code)}</code>
          <button type="button" class="secondary-button" data-copy-recovery-code>Copy</button>
        </div>
        <label class="recovery-confirm">
          <input type="checkbox" id="recoveryConfirmCheck" />
          <span>I have saved this code somewhere safe.</span>
        </label>
        <div class="form-actions">
          <button type="button" class="primary-button" data-done-recovery disabled>Done</button>
        </div>
      </div>
    `;
    accountBody.querySelector("[data-copy-recovery-code]")?.addEventListener("click", () => copyText(code, "Recovery code copied."));
    const confirmation = accountBody.querySelector("#recoveryConfirmCheck");
    const done = accountBody.querySelector("[data-done-recovery]");
    confirmation?.addEventListener("change", () => {
      done.disabled = !confirmation.checked;
    });
    done?.addEventListener("click", closeAccountModal);
    accountModal.classList.add("open");
    document.body.style.overflow = "hidden";
  }

  function openRecoveryCodeModal() {
    if (!accountModal || !accountBody) return;
    if (accountTitle) accountTitle.textContent = "Generate Recovery Code";
    accountBody.innerHTML = `
      <p class="modal-lead">Generating a new code immediately invalidates your previous recovery code.</p>
      <div class="auth-error" id="recoveryCodeError" aria-live="polite"></div>
      <div class="form-actions">
        <button type="button" class="secondary-button" data-cancel-recovery>Cancel</button>
        <button type="button" class="primary-button" data-confirm-recovery>Generate New Code</button>
      </div>
    `;
    accountBody.querySelector("[data-cancel-recovery]")?.addEventListener("click", closeAccountModal);
    accountBody.querySelector("[data-confirm-recovery]")?.addEventListener("click", async (event) => {
      const error = accountBody.querySelector("#recoveryCodeError");
      const action = event.currentTarget;
      error.textContent = "";
      action.disabled = true;
      action.textContent = "Generating…";
      try {
        const code = await rotateRecoveryCode();
        showRecoveryCodeInModal(code, "Your previous recovery code no longer works. Save this new code now.");
      } catch (err) {
        error.textContent = err?.message || "Could not generate a recovery code.";
        action.disabled = false;
        action.textContent = "Generate New Code";
      }
    });
    accountModal.classList.add("open");
    document.body.style.overflow = "hidden";
  }

  function openPasswordModal() {
    if (!accountModal || !accountBody) return;
    if (accountTitle) accountTitle.textContent = "Change Password";
    accountBody.innerHTML = `
      <form class="form-grid" id="changePasswordForm" novalidate>
        <div class="field">
          <label for="currentPasswordInput">Current password</label>
          <div class="password-input-wrap">
            <input id="currentPasswordInput" name="currentPassword" type="password" maxlength="128" autocomplete="current-password" required />
            <button class="password-toggle" type="button" data-password-toggle aria-label="Show password" aria-controls="currentPasswordInput" aria-pressed="false"></button>
          </div>
        </div>
        <div class="field">
          <label for="changeNewPasswordInput">New password</label>
          <div class="password-input-wrap">
            <input id="changeNewPasswordInput" name="newPassword" type="password" maxlength="128" minlength="6" autocomplete="new-password" required />
            <button class="password-toggle" type="button" data-password-toggle aria-label="Show password" aria-controls="changeNewPasswordInput" aria-pressed="false"></button>
          </div>
        </div>
        <div class="field">
          <label for="changeConfirmPasswordInput">Confirm new password</label>
          <div class="password-input-wrap">
            <input id="changeConfirmPasswordInput" name="confirmPassword" type="password" maxlength="128" minlength="6" autocomplete="new-password" required />
            <button class="password-toggle" type="button" data-password-toggle aria-label="Show password" aria-controls="changeConfirmPasswordInput" aria-pressed="false"></button>
          </div>
        </div>
        <div class="auth-error" id="changePasswordError" aria-live="polite"></div>
        <div class="form-actions">
          <button type="button" class="secondary-button" data-cancel-password>Cancel</button>
          <button type="submit" class="primary-button">Update Password</button>
        </div>
      </form>
    `;
    accountBody.querySelectorAll(".password-input-wrap").forEach(attachPasswordToggle);
    accountBody.querySelector("[data-cancel-password]")?.addEventListener("click", closeAccountModal);
    accountBody.querySelector("#changePasswordForm")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const error = form.querySelector("#changePasswordError");
      const submit = form.querySelector("[type='submit']");
      error.textContent = "";
      if (form.elements.newPassword.value !== form.elements.confirmPassword.value) {
        error.textContent = "The new passwords do not match.";
        return;
      }
      submit.disabled = true;
      submit.textContent = "Updating…";
      try {
        await changePassword(form.elements.currentPassword.value, form.elements.newPassword.value);
        closeAccountModal();
        showToast("Password updated.");
      } catch (err) {
        error.textContent = err?.message || "Could not update password.";
        submit.disabled = false;
        submit.textContent = "Update Password";
      }
    });
    accountModal.classList.add("open");
    document.body.style.overflow = "hidden";
  }

  button.addEventListener("click", (event) => {
    event.stopPropagation();
    const open = menu.classList.toggle("open");
    button.setAttribute("aria-expanded", String(open));
  });

  document.addEventListener("click", (event) => {
    if (!event.target.closest(".account-wrap")) {
      menu.classList.remove("open");
      button.setAttribute("aria-expanded", "false");
    }
  });

  accountModal?.querySelectorAll("[data-close-account-modal]").forEach((btn) => btn.addEventListener("click", closeAccountModal));
  accountModal?.addEventListener("click", (event) => {
    if (event.target === accountModal) closeAccountModal();
  });

  render();
}

export function createLedgerController({ user, onSelectLedger, onLedgersChanged }) {
  const bar = document.querySelector("#ledgerBar");
  const metaBar = document.querySelector("#ledgerMetaBar");
  const modal = document.querySelector("#ledgerModal");
  const modalTitle = document.querySelector("#ledgerModalTitle");
  const modalBody = document.querySelector("#ledgerModalBody");

  let ledgers = [];
  let activeId = "all";

  function closeModal() {
    modal?.classList.remove("open");
    document.body.style.overflow = "";
  }

  modal?.querySelectorAll("[data-close-ledger-modal]").forEach((btn) => btn.addEventListener("click", closeModal));
  modal?.addEventListener("click", (event) => {
    if (event.target === modal) closeModal();
  });

  function openCreateModal() {
    if (!modal || !modalBody || !modalTitle) return;
    modalTitle.textContent = "New Group";
    modalBody.innerHTML = `
      <p class="modal-lead">Create a group for a trip, flatmates, or event. New members cannot be added yet.</p>
      <form class="form-grid" id="createLedgerForm" novalidate>
        <div class="field">
          <label for="groupNameInput">Group name</label>
          <input id="groupNameInput" name="name" type="text" maxlength="48" placeholder="Goa Trip 2026" autocomplete="off" required />
        </div>
        <div class="auth-error" id="ledgerModalError" aria-live="polite"></div>
        <div class="form-actions">
          <button type="button" class="secondary-button" data-cancel-ledger>Cancel</button>
          <button type="submit" class="primary-button">Create Group</button>
        </div>
      </form>
    `;
    modalBody.querySelector("[data-cancel-ledger]")?.addEventListener("click", closeModal);
    modalBody.querySelector("#createLedgerForm")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const errEl = modalBody.querySelector("#ledgerModalError");
      errEl.textContent = "";
      try {
        const created = await createSharedLedger(event.currentTarget.elements.name.value, user);
        showToast(`Created "${created.name}".`);
        await onLedgersChanged(created.id);
        openManageModal(created);
      } catch (err) {
        errEl.textContent = err?.message || "Could not create group.";
      }
    });
    modal.classList.add("open");
    document.body.style.overflow = "hidden";
    modalBody.querySelector("#groupNameInput")?.focus();
  }

  async function openManageModal(ledger) {
    if (!modal || !modalBody || !modalTitle || !ledger) return;
    const isOwner = ledger.ownerId === user.id;
    modalTitle.textContent = ledger.name;
    modalBody.innerHTML = `
      <p class="modal-lead">New members cannot be added to groups at this time.</p>
      <div class="members-block">
        <h3>Members</h3>
        <div id="membersList" class="members-list"><span class="bill-meta">Loading members…</span></div>
      </div>
      <div class="form-actions" style="margin-top:16px">
        <button type="button" class="secondary-button" data-cancel-ledger>Done</button>
        <button type="button" class="danger-button" data-leave-ledger>${isOwner ? "Delete Group" : "Leave Group"}</button>
      </div>
    `;

    modalBody.querySelector("[data-cancel-ledger]")?.addEventListener("click", closeModal);
    modalBody.querySelector("[data-leave-ledger]")?.addEventListener("click", async () => {
      const msg = isOwner
        ? `Delete "${ledger.name}" and all its shared bills for everyone?`
        : `Leave "${ledger.name}"? You won't be able to rejoin through BillSnap.`;
      if (!window.confirm(msg)) return;
      try {
        await leaveOrDeleteLedger(ledger, user);
        closeModal();
        showToast(isOwner ? "Group deleted." : "Left group.");
        await onLedgersChanged("all");
      } catch (err) {
        showToast(err?.message || "Action failed.", "error");
      }
    });

    modal.classList.add("open");
    document.body.style.overflow = "hidden";

    try {
      const members = await getLedgerMembers(ledger.id);
      const list = modalBody.querySelector("#membersList");
      if (!list) return;
      list.innerHTML = members.map((m) => `
        <div class="member-row">
          <span class="member-avatar">${escapeHtml((m.displayName || "M").slice(0, 1).toUpperCase())}</span>
          <div class="member-info">
            <strong>${escapeHtml(m.displayName)}${m.id === user.id ? ' <span class="bill-meta">(you)</span>' : ""}</strong>
            <span>${m.username ? `@${escapeHtml(m.username)}` : "Member"}</span>
          </div>
          <span class="role-pill ${m.role === "owner" ? "owner" : ""}">${m.role === "owner" ? "Owner" : "Member"}</span>
        </div>
      `).join("");
    } catch {
      const list = modalBody.querySelector("#membersList");
      if (list) list.innerHTML = '<span class="bill-meta">Could not load members.</span>';
    }
  }

  function render(nextLedgers, nextActiveId) {
    ledgers = nextLedgers;
    activeId = nextActiveId;
    if (!bar) return;

    const pills = [
      `<button type="button" class="ledger-pill${activeId === "all" ? " active" : ""}" data-select-ledger="all">All</button>`,
      ...ledgers.map((l) => `
        <button type="button" class="ledger-pill${activeId === l.id ? " active" : ""}" data-select-ledger="${l.id}">
          <span class="group-dot" aria-hidden="true"></span>${escapeHtml(l.name)}
        </button>
      `),
      `<button type="button" class="ledger-pill action" data-new-ledger>+ Group</button>`
    ];

    bar.innerHTML = pills.join("");
    bar.querySelectorAll("[data-select-ledger]").forEach((btn) => {
      btn.addEventListener("click", () => onSelectLedger(btn.dataset.selectLedger));
    });
    bar.querySelector("[data-new-ledger]")?.addEventListener("click", openCreateModal);

    if (!metaBar) return;
    const activeLedger = ledgers.find((l) => l.id === activeId);
    if (!activeLedger) {
      metaBar.hidden = true;
      metaBar.innerHTML = "";
      return;
    }

    metaBar.hidden = false;
    metaBar.innerHTML = `
      <button type="button" class="secondary-button compact-btn" data-open-manage>Members &amp; Settings</button>
    `;

    metaBar.querySelector("[data-open-manage]")?.addEventListener("click", () => openManageModal(activeLedger));
  }

  return { render, closeModal, openCreateModal, openManageModal };
}
