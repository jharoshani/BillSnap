import { requireAuth } from "./auth.js";
import { MAX_PARTICIPANTS, equalSplit, exactSplit, percentageSplit, normalizeAmount, normalizePercentage } from "./splitMath.js";
import {
  createId,
  getActiveLedgerId,
  getBill,
  getBills,
  getLedgers,
  setActiveLedgerId,
  subscribeToSync,
  upsertBill
} from "./storage.js";
import { initTheme, toggleTheme, formatRupees, formatDate, showToast, escapeHtml, animateNumber, initPointerGlow, prefersReducedMotion } from "./ui.js";
import { createLedgerController, setupAccountMenu, updateSyncBadge } from "./workspace.js";

initTheme();
initPointerGlow();
document.querySelectorAll("[data-theme-toggle]").forEach((button) => button.addEventListener("click", toggleTheme));

const billModal = document.querySelector("#billModal");
const quickAddForm = document.querySelector("#quickAddForm");
const modalBillForm = document.querySelector("#modalBillForm");
const SPLIT_MODES = ["equal", "exact", "percentage"];

let currentUser = null;
let ledgers = [];
let billsCache = [];
let activeLedgerId = "all";
let editingId = null;
let modalResetTimer = null;
let ledgerController = null;
let syncTimer = null;
let unsubscribeSync = null;

function defaultLedgerId() {
  if (activeLedgerId !== "all" && ledgers.some((l) => l.id === activeLedgerId)) return activeLedgerId;
  return ledgers[0]?.id || "";
}

function ledgerNameById(id) {
  return ledgers.find((l) => l.id === id)?.name || "Group";
}

function formTemplate(bill = null) {
  if (ledgers.length === 0) {
    return `
      <div class="empty-state">
        <strong>Create a group first</strong>
        Bills must belong to a group. Create one to start adding bills.
        <button class="secondary-button" type="button" data-create-first-group>Create Group</button>
      </div>
    `;
  }

  const splitMode = bill?.splitMode || "equal";
  const selectedLedgerId = bill?.ledgerId || defaultLedgerId();
  const participants = bill?.participants?.length
    ? bill.participants
    : [{ name: "", share: 0, percentage: 0, paid: false }];

  const ledgerField = ledgers.length > 0 ? `
    <div class="field">
      <label for="ledgerSelect-${bill ? "modal" : "quick"}">Group</label>
      <select id="ledgerSelect-${bill ? "modal" : "quick"}" name="ledgerId">
        ${ledgers.map((l) => `<option value="${l.id}" ${l.id === selectedLedgerId ? "selected" : ""}>${escapeHtml(l.name)}</option>`).join("")}
      </select>
    </div>
  ` : "";

  return `
    <div class="form-grid">
      ${ledgerField}
      <div class="field">
        <label for="topicInput">Topic</label>
        <input id="topicInput" name="topic" type="text" maxlength="60" placeholder="Goa trip" value="${escapeHtml(bill?.topic || "")}" autocomplete="off" />
      </div>
      <div class="field">
        <label for="amountInput">Total Amount (₹)</label>
        <input id="amountInput" name="totalAmount" type="number" min="0" step="1" inputmode="numeric" placeholder="24000" value="${bill?.totalAmount ?? ""}" />
      </div>
      <div class="field">
        <label for="paidByInput">Paid By</label>
        <input id="paidByInput" name="paidBy" type="text" maxlength="60" placeholder="David" value="${escapeHtml(bill?.paidBy || "")}" autocomplete="off" />
      </div>
      <div class="field">
        <label>Split Mode</label>
        <div class="split-tabs" role="tablist" aria-label="Split mode" style="--tab-index:${Math.max(0, SPLIT_MODES.indexOf(splitMode))}">
          <span class="split-tab-indicator" aria-hidden="true"></span>
          ${SPLIT_MODES.map((mode) => `
            <button type="button" role="tab" data-split-mode="${mode}" class="${splitMode === mode ? "active" : ""}">
              ${mode === "equal" ? "Equal" : mode === "exact" ? "Exact (₹)" : "Percentage (%)"}
            </button>
          `).join("")}
        </div>
        <input type="hidden" name="splitMode" value="${splitMode}" />
      </div>
      <div class="field">
        <label>Participants <span class="bill-meta">(${participants.length}/20)</span></label>
        <div class="participants-editor">
          ${participants.map((participant, index) => participantRowTemplate(participant, index, splitMode)).join("")}
        </div>
        <button class="secondary-button" type="button" data-add-person ${participants.length >= MAX_PARTICIPANTS ? "disabled" : ""}>+ Add person</button>
        <div class="duplicate-notice" aria-live="polite"></div>
      </div>
      <div class="validation-message" aria-live="polite"></div>
      <div class="form-actions">
        ${bill ? '<button class="secondary-button" type="button" data-cancel-edit>Cancel</button>' : '<button class="secondary-button" type="button" data-reset-form>Clear</button>'}
        <button class="primary-button" type="submit">${bill ? "Save Changes" : "Create Bill"}</button>
      </div>
    </div>
  `;
}

function participantRowTemplate(participant, index, splitMode) {
  const extraField = splitMode === "exact"
    ? `<input name="participantShare" type="number" min="0" step="1" inputmode="numeric" aria-label="Share for participant ${index + 1}" value="${participant.share ?? 0}" style="width:92px" />`
    : splitMode === "percentage"
      ? `<input name="participantPercentage" type="number" min="0" max="100" step="1" inputmode="decimal" aria-label="Percentage for participant ${index + 1}" value="${participant.percentage ?? 0}" style="width:92px" />`
      : "";

  return `
    <div class="participant-editor-row" data-participant-row>
      <span class="participant-index">${index + 1}.</span>
      <input name="participantName" type="text" maxlength="40" placeholder="Person name" value="${escapeHtml(participant.name || "")}" autocomplete="off" />
      ${extraField}
      <button class="remove-person" type="button" data-remove-person aria-label="Remove participant">×</button>
    </div>
  `;
}

function setupForm(form) {
  form.addEventListener("click", (event) => {
    const modeButton = event.target.closest("[data-split-mode]");
    if (modeButton) {
      const mode = modeButton.dataset.splitMode;
      form.querySelectorAll("[data-split-mode]").forEach((button) => button.classList.toggle("active", button === modeButton));
      const tabs = form.querySelector(".split-tabs");
      if (tabs) tabs.style.setProperty("--tab-index", String(Math.max(0, SPLIT_MODES.indexOf(mode))));
      form.elements.splitMode.value = mode;
      refreshParticipantFields(form);
      validateForm(form);
    }

    if (event.target.closest("[data-add-person]")) addParticipant(form);
    if (event.target.closest("[data-remove-person]")) {
      const row = event.target.closest("[data-participant-row]");
      if (!row || row.classList.contains("is-leaving")) return;
      const activeRows = form.querySelectorAll("[data-participant-row]:not(.is-leaving)");
      if (activeRows.length <= 1) {
        showToast("A bill needs at least one participant.", "error");
        return;
      }
      if (prefersReducedMotion()) {
        row.remove();
        renumberParticipants(form);
        validateForm(form);
        return;
      }
      row.classList.add("is-leaving");
      window.setTimeout(() => {
        row.remove();
        renumberParticipants(form);
        validateForm(form);
      }, 190);
    }

    if (event.target.closest("[data-reset-form]")) {
      form.reset();
      form.elements.splitMode.value = "equal";
      form.querySelectorAll("[data-split-mode]").forEach((button) => button.classList.toggle("active", button.dataset.splitMode === "equal"));
      const tabs = form.querySelector(".split-tabs");
      if (tabs) tabs.style.setProperty("--tab-index", "0");
      if (form.elements.ledgerId) form.elements.ledgerId.value = defaultLedgerId();
      const editor = form.querySelector(".participants-editor");
      editor.innerHTML = participantRowTemplate({ name: "" }, 0, "equal");
      renumberParticipants(form);
      validateForm(form);
    }

    if (event.target.closest("[data-cancel-edit]")) closeModal();
  });

  form.addEventListener("input", () => {
    updateDuplicateNotice(form);
    validateForm(form);
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    saveFromForm(form);
  });
}

setupForm(quickAddForm);
setupForm(modalBillForm);

function addParticipant(form) {
  const rows = form.querySelectorAll("[data-participant-row]");
  if (rows.length >= MAX_PARTICIPANTS) {
    showToast("Maximum 20 participants allowed.", "error");
    return;
  }
  const splitMode = form.elements.splitMode.value;
  const editor = form.querySelector(".participants-editor");
  editor.insertAdjacentHTML("beforeend", participantRowTemplate({ name: "", share: 0, percentage: 0 }, rows.length, splitMode));
  const addedRow = editor.lastElementChild;
  if (addedRow) {
    addedRow.classList.add("is-entering");
    window.setTimeout(() => addedRow.classList.remove("is-entering"), 280);
  }
  renumberParticipants(form);
  validateForm(form);
}

function renumberParticipants(form) {
  const rows = [...form.querySelectorAll("[data-participant-row]")];
  rows.forEach((row, index) => {
    row.querySelector(".participant-index").textContent = `${index + 1}.`;
  });
  const label = form.querySelector(".field label span");
  if (label) label.textContent = `(${rows.length}/20)`;
  const addButton = form.querySelector("[data-add-person]");
  if (addButton) addButton.disabled = rows.length >= MAX_PARTICIPANTS;
  updateDuplicateNotice(form);
}

function refreshParticipantFields(form) {
  const mode = form.elements.splitMode.value;
  form.querySelectorAll("[data-participant-row]").forEach((row, index) => {
    row.querySelectorAll('input[name="participantShare"], input[name="participantPercentage"]').forEach((input) => input.remove());
    if (mode === "equal") return;
    const name = mode === "exact" ? "participantShare" : "participantPercentage";
    const label = mode === "exact" ? "Share" : "Percentage";
    const removeButton = row.querySelector("[data-remove-person]");
    removeButton.insertAdjacentHTML("beforebegin", `<input name="${name}" type="number" min="0" ${mode === "percentage" ? 'max="100"' : ""} step="${mode === "exact" ? "1" : "0.01"}" inputmode="${mode === "exact" ? "numeric" : "decimal"}" aria-label="${label} for participant ${index + 1}" value="0" style="width:92px" />`);
  });
}

function updateDuplicateNotice(form) {
  const names = [...form.querySelectorAll('[name="participantName"]')].map((input) => input.value.trim().toLocaleLowerCase()).filter(Boolean);
  const duplicate = names.find((name, index) => names.indexOf(name) !== index);
  const notice = form.querySelector(".duplicate-notice");
  if (notice) notice.textContent = duplicate ? "i: This name already exists" : "";
}

function validateForm(form) {
  const topic = form.elements.topic.value.trim();
  const rawTotal = Number(form.elements.totalAmount.value);
  const total = normalizeAmount(rawTotal);
  const rows = [...form.querySelectorAll("[data-participant-row]:not(.is-leaving)")];
  const names = rows.map((row) => row.querySelector('[name="participantName"]').value.trim());
  const message = form.querySelector(".validation-message");

  let error = "";
  let info = "";
  if (!topic) error = "Enter a topic.";
  else if (topic.length > 60) error = "Topic must be 60 characters or fewer.";
  else if (rows.length < 1) error = "A bill needs at least one participant.";
  else if (rows.length > MAX_PARTICIPANTS) error = "Maximum 20 participants allowed.";
  else if (names.some((name) => !name)) error = "Every participant needs a name.";
  else if (names.some((name) => name.length > 40)) error = "Participant names must be 40 characters or fewer.";
  else if (form.elements.totalAmount.value === "" || !Number.isFinite(rawTotal) || rawTotal < 0) error = "Enter a valid amount of ₹0 or more.";
  else if (!Number.isInteger(rawTotal)) error = "Use whole rupees without paise.";
  else if (total > 999999999) error = "Amount is too large.";
  else if (form.elements.splitMode.value === "exact") {
    const shareInputs = [...form.querySelectorAll('[name="participantShare"]')];
    const rawShares = shareInputs.map((input) => Number(input.value));
    if (rawShares.some((share) => !Number.isFinite(share) || share < 0 || !Number.isInteger(share))) {
      error = "Exact shares must be whole rupees.";
    } else {
      const shares = rawShares.map(normalizeAmount);
      const sum = shares.reduce((acc, share) => acc + share, 0);
      if (sum === total) info = "Total matched ✓";
      else error = `₹${(total - sum).toLocaleString("en-IN")} left to assign`;
    }
  } else if (form.elements.splitMode.value === "percentage") {
    const percentages = [...form.querySelectorAll('[name="participantPercentage"]')].map((input) => normalizePercentage(input.value));
    const sum = percentages.reduce((acc, percentage) => acc + percentage, 0);
    if (percentages.some((percentage) => percentage < 0 || percentage > 100)) error = "Each percentage must be between 0 and 100.";
    else if (Math.abs(sum - 100) < 0.0001) info = "Percentages matched ✓";
    else error = "Must equal 100%";
  }

  if (message) {
    message.textContent = error || info;
    message.style.color = info ? "var(--settled)" : "var(--pending)";
  }
  return error;
}

function collectForm(form) {
  const topic = form.elements.topic.value.trim();
  const totalAmount = normalizeAmount(form.elements.totalAmount.value);
  const paidBy = form.elements.paidBy.value.trim();
  const splitMode = form.elements.splitMode.value;
  const ledgerId = form.elements.ledgerId?.value || defaultLedgerId();
  const rows = [...form.querySelectorAll("[data-participant-row]:not(.is-leaving)")];
  const names = rows.map((row) => row.querySelector('[name="participantName"]').value.trim());

  let shares;
  let percentages = names.map(() => 0);
  if (splitMode === "equal") shares = equalSplit(totalAmount, names.length);
  else if (splitMode === "exact") {
    shares = exactSplit(rows.map((row) => row.querySelector('[name="participantShare"]').value));
  } else {
    percentages = rows.map((row) => normalizePercentage(row.querySelector('[name="participantPercentage"]').value));
    shares = percentageSplit(totalAmount, percentages);
  }

  return { topic, totalAmount, paidBy, splitMode, ledgerId, names, shares, percentages };
}

function paidByMatches(participantName, paidBy) {
  return paidBy && participantName.trim().toLocaleLowerCase() === paidBy.trim().toLocaleLowerCase();
}

async function saveFromForm(form) {
  if (!defaultLedgerId()) {
    showToast("Create a group before adding a bill.", "error");
    return;
  }
  if (validateForm(form) !== "") {
    showToast("Please fix the highlighted form values.", "error");
    return;
  }

  const data = collectForm(form);
  const existing = editingId ? (billsCache.find((b) => b.id === editingId) || await getBill(editingId)) : null;
  const participants = data.names.map((name, index) => {
    const normalized = name.toLocaleLowerCase();
    const old = existing?.participants?.find((participant) =>
      participant.name.trim().toLocaleLowerCase() === normalized
    );
    const matchesPayer = paidByMatches(name, data.paidBy);
    const paid = existing ? Boolean(old?.paid) || matchesPayer : matchesPayer;
    return {
      name,
      share: data.shares[index],
      percentage: data.percentages[index],
      paid
    };
  });

  let status;
  let settledAt = existing?.settledAt || null;
  if (data.totalAmount === 0) {
    participants.forEach((participant) => { participant.paid = true; });
    status = "settled";
    settledAt = existing?.status === "settled" ? existing.settledAt : Date.now();
  } else {
    status = participants.every((participant) => participant.paid) ? "settled" : "unsettled";
    settledAt = status === "settled" ? (existing?.status === "settled" ? existing.settledAt : Date.now()) : null;
  }

  const bill = {
    id: existing?.id || createId(),
    ledgerId: data.ledgerId,
    topic: data.topic,
    totalAmount: data.totalAmount,
    paidBy: data.paidBy,
    splitMode: data.splitMode,
    status,
    participants,
    createdBy: existing?.createdBy || currentUser.id,
    createdByName: existing?.createdByName || currentUser.displayName || "Member",
    createdAt: existing?.createdAt || Date.now(),
    settledAt
  };

  try {
    await upsertBill(bill, currentUser);
    closeModal();
    editingId = null;
    if (form === quickAddForm) {
      quickAddForm.innerHTML = formTemplate();
    }
    showToast(existing ? "Bill updated." : "Bill created.");
    await refreshBills({ animate: false });

    if (status === "settled") {
      window.location.href = "./history.html";
    }
  } catch (err) {
    showToast(err?.message || "Could not save bill.", "error");
  }
}

function renderBills({ animate = true } = {}) {
  const unsettled = billsCache.filter((bill) => bill.status === "unsettled");
  const container = document.querySelector("#billsList");
  if (unsettled.length === 0) {
    const activeLedger = ledgers.find((l) => l.id === activeLedgerId);
    container.innerHTML = `
      <div class="empty-state">
        ${ledgers.length === 0
          ? `<strong>Create a group to get started</strong>
             Add a group before creating your first bill.
             <button class="secondary-button" type="button" data-create-first-group>Create Group</button>`
          : `<strong>No unsettled bills${activeLedger ? ` in ${escapeHtml(activeLedger.name)}` : ""}</strong>
             Add a bill to start tracking settlements.`}
      </div>
    `;
    return;
  }

  container.innerHTML = unsettled.map((bill, index) => cardTemplate(bill, index, animate)).join("");
  container.querySelectorAll("[data-toggle-paid]").forEach((button) => {
    button.addEventListener("click", () => togglePaid(button.dataset.billId, button.dataset.participantIndex));
  });
  container.querySelectorAll("[data-edit-bill]").forEach((button) => {
    button.addEventListener("click", () => openEdit(button.dataset.editBill));
  });
}

function cardTemplate(bill, index = 0, animate = true) {
  const paidTotal = bill.participants.filter((participant) => participant.paid).reduce((sum, participant) => sum + participant.share, 0);
  const remaining = Math.max(0, bill.totalAmount - paidTotal);
  const progress = bill.totalAmount === 0 ? 100 : Math.min(100, (paidTotal / bill.totalAmount) * 100);
  const roundedProgress = Math.round(progress);
  const ledger = ledgers.find((l) => l.id === bill.ledgerId);
  const showLedgerTag = activeLedgerId === "all" && ledger;
  const creatorNote = ledger && bill.createdByName ? ` · Added by ${escapeHtml(bill.createdByName)}` : "";

  return `
    <article class="bill-card${animate ? "" : " no-enter"}" data-card-id="${bill.id}" style="--i:${index}">
      <div class="bill-card-header">
        <div>
          <h2>${escapeHtml(bill.topic)}</h2>
          <div class="bill-meta">
            ${formatDate(bill.createdAt)}${creatorNote}
            ${showLedgerTag ? `<span class="ledger-chip shared">${escapeHtml(ledgerNameById(bill.ledgerId))}</span>` : ""}
          </div>
        </div>
        <div class="card-actions">
          <span class="status-badge unsettled">Unsettled</span>
          <button class="secondary-button" type="button" data-edit-bill="${bill.id}">Edit</button>
        </div>
      </div>
      <div class="bill-summary">
        <div class="bill-total">${formatRupees(bill.totalAmount)}</div>
        <div class="bill-paid-by">Paid by: ${escapeHtml(bill.paidBy || "Unspecified")}</div>
      </div>
      <div class="participant-list">
        ${bill.participants.map((participant, idx) => `
          <div class="participant-row${participant.paid ? " is-paid" : ""}">
            <span class="participant-index">${idx + 1}.</span>
            <div class="participant-name">
              <strong>${escapeHtml(participant.name)}</strong>
              <span class="participant-share">${formatRupees(participant.share)}</span>
            </div>
            <button class="paid-toggle ${participant.paid ? "paid" : ""}" type="button" data-toggle-paid data-bill-id="${bill.id}" data-participant-index="${idx}" aria-label="Toggle paid status for ${escapeHtml(participant.name)}">
              ${participant.paid ? "Paid" : "Mark Paid"}
            </button>
          </div>
        `).join("")}
      </div>
      <div class="progress-wrap">
        <div class="progress-copy">
          <span data-remaining-amount="${remaining}">Remaining: ${formatRupees(remaining)} to collect</span>
          <span data-progress-value="${roundedProgress}">${roundedProgress}%</span>
        </div>
        <div class="progress-track"><div class="progress-fill" style="width:${progress}%"></div></div>
      </div>
    </article>
  `;
}

function updateCardProgress(card, bill, isPaid) {
  const paidTotal = bill.participants.filter((participant) => participant.paid).reduce((sum, participant) => sum + participant.share, 0);
  const remaining = Math.max(0, bill.totalAmount - paidTotal);
  const progress = bill.totalAmount === 0 ? 100 : Math.min(100, (paidTotal / bill.totalAmount) * 100);
  const roundedProgress = Math.round(progress);

  const remainingEl = card.querySelector("[data-remaining-amount]");
  if (remainingEl) {
    const prevRemaining = Number(remainingEl.dataset.remainingAmount ?? remaining);
    remainingEl.dataset.remainingAmount = String(remaining);
    animateNumber(remainingEl, prevRemaining, remaining, (val) => `Remaining: ${formatRupees(val)} to collect`);
  }

  const pctEl = card.querySelector("[data-progress-value]");
  if (pctEl) {
    const prevPct = Number(pctEl.dataset.progressValue ?? roundedProgress);
    pctEl.dataset.progressValue = String(roundedProgress);
    animateNumber(pctEl, prevPct, roundedProgress, (val) => `${val}%`);
  }

  const fill = card.querySelector(".progress-fill");
  if (fill) {
    fill.style.width = `${progress}%`;
    if (isPaid) {
      fill.classList.remove("shimmer");
      void fill.offsetWidth;
      fill.classList.add("shimmer");
    }
  }
}

async function togglePaid(billId, participantIndex) {
  const card = document.querySelector(`[data-card-id="${billId}"]`);
  if (card?.classList.contains("settled-pulse") || card?.classList.contains("settling")) return;

  const bill = billsCache.find((b) => b.id === billId);
  if (!bill) return;
  const index = Number(participantIndex);
  const nextPaid = !bill.participants[index].paid;
  bill.participants[index].paid = nextPaid;

  const button = card?.querySelector(`[data-toggle-paid][data-participant-index="${index}"]`);
  const row = button?.closest(".participant-row");

  if (button) {
    button.classList.toggle("paid", nextPaid);
    button.textContent = nextPaid ? "Paid" : "Mark Paid";
    button.classList.remove("pop");
    void button.offsetWidth;
    button.classList.add("pop");
  }
  if (row) row.classList.toggle("is-paid", nextPaid);

  const isAllPaid = bill.participants.every((participant) => participant.paid);
  if (isAllPaid) {
    bill.status = "settled";
    bill.settledAt = Date.now();
    if (card) {
      updateCardProgress(card, bill, true);
      card.classList.add("settled-pulse");
      window.setTimeout(() => card.classList.add("settling"), prefersReducedMotion() ? 0 : 180);
    }
    try {
      await upsertBill(bill, currentUser);
      showToast("Bill settled.");
      window.setTimeout(() => renderBills({ animate: false }), prefersReducedMotion() ? 0 : 500);
    } catch (err) {
      showToast(err?.message || "Sync failed.", "error");
      await refreshBills({ animate: false });
    }
  } else {
    bill.status = "unsettled";
    bill.settledAt = null;
    if (card) updateCardProgress(card, bill, nextPaid);
    try {
      await upsertBill(bill, currentUser);
    } catch (err) {
      showToast(err?.message || "Sync failed.", "error");
      await refreshBills({ animate: false });
    }
  }
}

function openModal() {
  if (modalResetTimer) {
    clearTimeout(modalResetTimer);
    modalResetTimer = null;
  }
  if (!editingId) billModal.querySelector("#billModalTitle").textContent = "Add Bill";
  billModal.classList.add("open");
  document.body.style.overflow = "hidden";
  billModal.querySelector("#topicInput")?.focus();
}

function closeModal() {
  billModal.classList.remove("open");
  document.body.style.overflow = "";
  editingId = null;
  if (modalResetTimer) clearTimeout(modalResetTimer);
  modalResetTimer = window.setTimeout(() => {
    billModal.querySelector("#billModalTitle").textContent = "Add Bill";
    modalBillForm.innerHTML = formTemplate();
    modalResetTimer = null;
  }, prefersReducedMotion() ? 0 : 240);
}

async function openEdit(id) {
  const bill = billsCache.find((b) => b.id === id) || await getBill(id);
  if (!bill) return;
  if (modalResetTimer) {
    clearTimeout(modalResetTimer);
    modalResetTimer = null;
  }
  editingId = id;
  modalBillForm.innerHTML = formTemplate(bill);
  billModal.querySelector("#billModalTitle").textContent = "Edit Bill";
  openModal();
}

function syncQuickFormLedger() {
  if (quickAddForm.elements.ledgerId && !quickAddForm.elements.topic.value.trim()) {
    quickAddForm.elements.ledgerId.value = defaultLedgerId();
  }
}

async function refreshBills({ animate = false } = {}) {
  const targetIds = activeLedgerId === "all"
    ? ledgers.map((l) => l.id)
    : [activeLedgerId];
  billsCache = targetIds.length > 0 ? await getBills(targetIds) : [];
  renderBills({ animate });
}

async function loadWorkspace(preferredLedgerId = null, { animate = false } = {}) {
  ledgers = await getLedgers(currentUser);
  if (preferredLedgerId) activeLedgerId = preferredLedgerId;
  if (activeLedgerId !== "all" && !ledgers.some((l) => l.id === activeLedgerId)) {
    activeLedgerId = "all";
  }
  setActiveLedgerId(activeLedgerId);
  ledgerController.render(ledgers, activeLedgerId);
  document.querySelectorAll("[data-open-bill-modal]").forEach((button) => {
    button.disabled = ledgers.length === 0;
  });

  const activeLedger = ledgers.find((l) => l.id === activeLedgerId);
  const subtitle = document.querySelector("#pageSubtitle");
  if (subtitle) {
    subtitle.textContent = activeLedger
      ? `Group · ${activeLedger.name}`
      : ledgers.length === 0
        ? "Create a group before adding bills."
        : "Track what you still need to collect.";
  }

  syncQuickFormLedger();
  await refreshBills({ animate });
}

document.querySelectorAll("[data-open-bill-modal]").forEach((button) => button.addEventListener("click", () => {
  if (ledgers.length === 0) {
    ledgerController?.openCreateModal();
    return;
  }
  modalBillForm.innerHTML = formTemplate();
  openModal();
}));
document.addEventListener("click", (event) => {
  if (event.target.closest("[data-create-first-group]")) {
    ledgerController?.openCreateModal();
  }
});
document.querySelectorAll("[data-close-modal]").forEach((button) => button.addEventListener("click", closeModal));
billModal.addEventListener("click", (event) => {
  if (event.target === billModal) closeModal();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (billModal.classList.contains("open")) closeModal();
    ledgerController?.closeModal();
  }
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
      syncQuickFormLedger();
      const activeLedger = ledgers.find((l) => l.id === activeLedgerId);
      const subtitle = document.querySelector("#pageSubtitle");
      if (subtitle) {
        subtitle.textContent = activeLedger
          ? `Group · ${activeLedger.name}`
          : ledgers.length === 0
            ? "Create a group before adding bills."
            : "Track what you still need to collect.";
      }
      await refreshBills({ animate: true });
    },
    onLedgersChanged: async (focusId) => {
      await loadWorkspace(focusId, { animate: true });
      quickAddForm.innerHTML = formTemplate();
      modalBillForm.innerHTML = formTemplate();
    }
  });

  await loadWorkspace(activeLedgerId, { animate: true });
  quickAddForm.innerHTML = formTemplate();
  modalBillForm.innerHTML = formTemplate();

  const editId = new URLSearchParams(window.location.search).get("edit");
  if (editId) openEdit(editId);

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
  showToast(err?.message || "Failed to load workspace.", "error");
});
