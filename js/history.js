import { requireAuth } from "./auth.js";
import {
  canDeleteBill,
  deleteBill,
  getActiveLedgerId,
  getBills,
  getLedgers,
  setActiveLedgerId,
  subscribeToSync,
  upsertBill
} from "./storage.js";
import { initTheme, toggleTheme, formatRupees, formatDate, showToast, escapeHtml, initPointerGlow, prefersReducedMotion } from "./ui.js";
import { createLedgerController, setupAccountMenu, updateSyncBadge } from "./workspace.js";

initTheme();
initPointerGlow();
document.querySelectorAll("[data-theme-toggle]").forEach((button) => button.addEventListener("click", toggleTheme));

const searchInput = document.querySelector("#historySearch");
const historyList = document.querySelector("#historyList");

let currentUser = null;
let ledgers = [];
let billsCache = [];
let activeLedgerId = "all";
let ledgerController = null;
let syncTimer = null;
let unsubscribeSync = null;

function ledgerById(id) {
  return ledgers.find((l) => l.id === id) || null;
}

function renderHistory(query = "", { animate = true } = {}) {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const settled = billsCache
    .filter((bill) => bill.status === "settled")
    .filter((bill) => !normalizedQuery || bill.topic.toLocaleLowerCase().includes(normalizedQuery))
    .sort((a, b) => (b.settledAt || b.createdAt) - (a.settledAt || a.createdAt));

  if (settled.length === 0) {
    historyList.innerHTML = `
      <div class="empty-state">
        <strong>${normalizedQuery ? "No matching bills" : "No settled bills"}</strong>
        ${normalizedQuery ? "Try another topic name." : "Bills appear here after every participant is paid."}
      </div>
    `;
    return;
  }

  historyList.innerHTML = settled.map((bill, index) => historyCardTemplate(bill, index, animate)).join("");

  historyList.querySelectorAll("[data-reopen-bill]").forEach((button) => {
    button.addEventListener("click", () => reopenBill(button.dataset.reopenBill));
  });
  historyList.querySelectorAll("[data-delete-bill]").forEach((button) => {
    button.addEventListener("click", () => deleteBillWithConfirmation(button.dataset.deleteBill));
  });
  historyList.querySelectorAll("[data-edit-bill]").forEach((button) => {
    button.addEventListener("click", () => {
      window.location.href = `./home.html?edit=${encodeURIComponent(button.dataset.editBill)}`;
    });
  });
}

function historyCardTemplate(bill, index = 0, animate = true) {
  const ledger = ledgerById(bill.ledgerId);
  const showLedgerTag = activeLedgerId === "all" && ledger;
  const allowDelete = canDeleteBill(bill, ledger, currentUser);
  const creatorNote = ledger && bill.createdByName ? ` · Added by ${escapeHtml(bill.createdByName)}` : "";

  return `
    <article class="bill-card${animate ? "" : " no-enter"}" data-card-id="${bill.id}" style="--i:${index}">
      <div class="bill-card-header">
        <div>
          <h2>${escapeHtml(bill.topic)}</h2>
          <div class="bill-meta">
            Settled ${formatDate(bill.settledAt)}${creatorNote}
            ${showLedgerTag ? `<span class="ledger-chip shared">${escapeHtml(ledger.name)}</span>` : ""}
          </div>
        </div>
        <div class="card-actions">
          <span class="status-badge settled">Settled</span>
          <button class="secondary-button" type="button" data-edit-bill="${bill.id}">Edit</button>
        </div>
      </div>
      <div class="bill-summary">
        <div class="bill-total">${formatRupees(bill.totalAmount)}</div>
        <div class="bill-paid-by">Paid by: ${escapeHtml(bill.paidBy || "Unspecified")}</div>
      </div>
      <div class="participant-list">
        ${bill.participants.map((participant, idx) => `
          <div class="participant-row is-paid">
            <span class="participant-index">${idx + 1}.</span>
            <div class="participant-name">
              <strong>${escapeHtml(participant.name)}</strong>
              <span class="participant-share">${formatRupees(participant.share)}</span>
            </div>
            <button class="paid-toggle paid" type="button" disabled aria-label="${escapeHtml(participant.name)} paid">Paid</button>
          </div>
        `).join("")}
      </div>
      <div class="form-actions${allowDelete ? "" : " single"}" style="margin-top:16px">
        <button class="secondary-button" type="button" data-reopen-bill="${bill.id}">Reopen</button>
        ${allowDelete ? `<button class="danger-button" type="button" data-delete-bill="${bill.id}">Delete</button>` : ""}
      </div>
    </article>
  `;
}

async function reopenBill(id) {
  const card = historyList.querySelector(`[data-card-id="${id}"]`);
  if (card?.classList.contains("reopening") || card?.classList.contains("deleting")) return;
  const bill = billsCache.find((b) => b.id === id);
  if (!bill) return;

  bill.status = "unsettled";
  bill.settledAt = null;
  try {
    await upsertBill(bill, currentUser);
    showToast("Bill reopened.");
    if (card && !prefersReducedMotion()) {
      card.classList.add("reopening");
      window.setTimeout(() => renderHistory(searchInput.value, { animate: false }), 280);
    } else {
      renderHistory(searchInput.value, { animate: false });
    }
  } catch (err) {
    showToast(err?.message || "Could not reopen bill.", "error");
    await refreshBills({ animate: false });
  }
}

async function deleteBillWithConfirmation(id) {
  const card = historyList.querySelector(`[data-card-id="${id}"]`);
  if (card?.classList.contains("reopening") || card?.classList.contains("deleting")) return;
  const bill = billsCache.find((b) => b.id === id);
  if (!bill) return;
  if (!window.confirm(`Delete "${bill.topic}" permanently?`)) return;

  const ledger = ledgerById(bill.ledgerId);
  try {
    await deleteBill(id, ledger, currentUser);
    billsCache = billsCache.filter((b) => b.id !== id);
    showToast("Bill deleted.");
    if (card && !prefersReducedMotion()) {
      card.classList.add("deleting");
      window.setTimeout(() => renderHistory(searchInput.value, { animate: false }), 280);
    } else {
      renderHistory(searchInput.value, { animate: false });
    }
  } catch (err) {
    showToast(err?.message || "Could not delete bill.", "error");
  }
}

async function refreshBills({ animate = false } = {}) {
  const targetIds = activeLedgerId === "all"
    ? ledgers.map((l) => l.id)
    : [activeLedgerId];
  billsCache = targetIds.length > 0 ? await getBills(targetIds) : [];
  renderHistory(searchInput.value, { animate });
}

async function loadWorkspace(preferredLedgerId = null, { animate = false } = {}) {
  ledgers = await getLedgers(currentUser);
  if (preferredLedgerId) activeLedgerId = preferredLedgerId;
  if (activeLedgerId !== "all" && !ledgers.some((l) => l.id === activeLedgerId)) {
    activeLedgerId = "all";
  }
  setActiveLedgerId(activeLedgerId);
  ledgerController.render(ledgers, activeLedgerId);
  await refreshBills({ animate });
}

searchInput.addEventListener("input", () => renderHistory(searchInput.value, { animate: true }));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") ledgerController?.closeModal();
});

async function bootstrap() {
  currentUser = await requireAuth();
  if (!currentUser) return;

  activeLedgerId = getActiveLedgerId();

  setupAccountMenu(currentUser);

  ledgerController = createLedgerController({
    user: currentUser,
    onSelectLedger: async (nextId) => {
      activeLedgerId = nextId;
      setActiveLedgerId(nextId);
      ledgerController.render(ledgers, activeLedgerId);
      await refreshBills({ animate: true });
    },
    onLedgersChanged: async (focusId) => {
      await loadWorkspace(focusId, { animate: true });
    }
  });

  await loadWorkspace(activeLedgerId, { animate: true });

  unsubscribeSync = await subscribeToSync(
    () => {
      clearTimeout(syncTimer);
      syncTimer = window.setTimeout(() => {
        loadWorkspace(activeLedgerId, { animate: false }).catch(() => {});
      }, 120);
    },
    (status) => updateSyncBadge(status)
  );

  window.addEventListener("beforeunload", () => {
    if (unsubscribeSync) unsubscribeSync();
  });
}

bootstrap().catch((err) => {
  showToast(err?.message || "Failed to load history.", "error");
});
