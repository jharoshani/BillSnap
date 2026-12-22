import { getSupabase, isCloudEnabled } from "./supabase.js";

const LEGACY_BILLS_KEY = "billsnap_bills_v1";
const LOCAL_LEDGERS_KEY = "billsnap_local_ledgers_v1";
const LOCAL_MEMBERS_KEY = "billsnap_local_members_v1";
const LOCAL_BILLS_KEY = "billsnap_local_bills_v2";
const LOCAL_PROFILES_KEY = "billsnap_local_profiles_v1";
const ACTIVE_LEDGER_KEY = "billsnap_active_ledger_v1";

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function createId() {
  return globalThis.crypto?.randomUUID?.() || `bill-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function readJson(key, fallback) {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || "null");
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function readLocalLedgers() {
  const ledgers = readJson(LOCAL_LEDGERS_KEY, []);
  let changed = false;
  const migrated = ledgers.map((ledger) => {
    const next = { ...ledger };
    ["inviteCode", "invite_code", "isPersonal", "is_personal"].forEach((key) => {
      if (key in next) {
        delete next[key];
        changed = true;
      }
    });
    return next;
  });
  if (changed) writeJson(LOCAL_LEDGERS_KEY, migrated);
  return migrated;
}

function migrateLegacyBillsToLedger(ledger, user) {
  const legacy = readJson(LEGACY_BILLS_KEY, []);
  if (!Array.isArray(legacy) || legacy.length === 0) return;

  const bills = readJson(LOCAL_BILLS_KEY, []);
  legacy.forEach((bill) => {
    if (!bills.some((existing) => existing.id === bill.id)) {
      bills.push({
        ...bill,
        ledgerId: ledger.id,
        createdBy: user.id,
        createdByName: user.displayName || "Member"
      });
    }
  });
  writeJson(LOCAL_BILLS_KEY, bills);
  localStorage.removeItem(LEGACY_BILLS_KEY);
}

const syncChannel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("billsnap_sync") : null;

function notifyLocalChange(reason = "update") {
  syncChannel?.postMessage({ reason, at: Date.now() });
}

export function getActiveLedgerId() {
  return localStorage.getItem(ACTIVE_LEDGER_KEY) || "all";
}

export function setActiveLedgerId(ledgerId) {
  localStorage.setItem(ACTIVE_LEDGER_KEY, ledgerId || "all");
}

function saveLocalProfile(user) {
  const profiles = readJson(LOCAL_PROFILES_KEY, {});
  Object.values(profiles).forEach((profile) => {
    if (profile && typeof profile === "object") delete profile.isGuest;
  });
  profiles[user.id] = {
    id: user.id,
    displayName: user.displayName || user.username || "Member",
    username: user.username || null
  };
  writeJson(LOCAL_PROFILES_KEY, profiles);
}

function mapLedgerRow(row, role = "member") {
  return {
    id: row.id,
    name: row.name,
    ownerId: row.owner_id ?? row.ownerId,
    role,
    createdAt: row.created_at ?? row.createdAt ?? Date.now()
  };
}

function mapBillRow(row) {
  return {
    id: row.id,
    ledgerId: row.ledger_id ?? row.ledgerId,
    topic: row.topic,
    totalAmount: Number(row.total_amount ?? row.totalAmount ?? 0),
    paidBy: row.paid_by ?? row.paidBy ?? "",
    splitMode: row.split_mode ?? row.splitMode ?? "equal",
    status: row.status || "unsettled",
    participants: Array.isArray(row.participants) ? row.participants : [],
    createdBy: row.created_by ?? row.createdBy ?? "",
    createdByName: row.created_by_name ?? row.createdByName ?? "Member",
    createdAt: Number(row.created_at ?? row.createdAt ?? Date.now()),
    settledAt: row.settled_at ?? row.settledAt ?? null
  };
}

function toBillRow(bill, user) {
  return {
    id: bill.id,
    ledger_id: bill.ledgerId,
    topic: bill.topic,
    total_amount: bill.totalAmount,
    paid_by: bill.paidBy || "",
    split_mode: bill.splitMode || "equal",
    status: bill.status || "unsettled",
    participants: bill.participants || [],
    created_by: bill.createdBy || user.id,
    created_by_name: bill.createdByName || user.displayName || "Member",
    created_at: bill.createdAt || Date.now(),
    settled_at: bill.settledAt ?? null
  };
}

// =============================================================================
// Groups
// =============================================================================

export async function getLedgers(user) {
  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    const { data, error } = await supabase
      .from("ledger_members")
      .select("role, ledgers ( id, name, owner_id, created_at )")
      .eq("user_id", user.id);

    if (error) throw new Error(error.message);
    const list = (data || [])
      .filter((row) => row.ledgers)
      .map((row) => mapLedgerRow(row.ledgers, row.role));

    return list.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  }

  saveLocalProfile(user);
  const ledgers = readLocalLedgers();
  const members = readJson(LOCAL_MEMBERS_KEY, []);
  const myMemberships = members.filter((m) => m.userId === user.id);
  const roleById = new Map(myMemberships.map((m) => [m.ledgerId, m.role]));

  return ledgers
    .filter((l) => roleById.has(l.id))
    .map((l) => mapLedgerRow(l, roleById.get(l.id)))
    .sort((a, b) => a.createdAt - b.createdAt);
}

export async function createSharedLedger(name, user) {
  const cleanName = String(name || "").trim();
  if (!cleanName) throw new Error("Enter a group name.");
  if (cleanName.length > 48) throw new Error("Group name must be 48 characters or fewer.");

  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    const { data, error } = await supabase.rpc("create_ledger_with_owner", {
      p_name: cleanName
    });
    if (error) throw new Error(error.message);
    return mapLedgerRow(data, "owner");
  }

  saveLocalProfile(user);
  const ledgers = readLocalLedgers();
  const members = readJson(LOCAL_MEMBERS_KEY, []);
  const ledger = {
    id: createId(),
    name: cleanName,
    ownerId: user.id,
    createdAt: Date.now()
  };
  ledgers.push(ledger);
  members.push({ ledgerId: ledger.id, userId: user.id, role: "owner", joinedAt: Date.now() });
  writeJson(LOCAL_LEDGERS_KEY, ledgers);
  writeJson(LOCAL_MEMBERS_KEY, members);
  migrateLegacyBillsToLedger(ledger, user);
  notifyLocalChange("ledger_created");
  return mapLedgerRow(ledger, "owner");
}

export async function leaveOrDeleteLedger(ledger, user) {
  if (!ledger) throw new Error("Group not found.");

  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    if (ledger.ownerId === user.id) {
      const { error } = await supabase.from("ledgers").delete().eq("id", ledger.id);
      if (error) throw new Error(error.message);
    } else {
      const { error } = await supabase
        .from("ledger_members")
        .delete()
        .eq("ledger_id", ledger.id)
        .eq("user_id", user.id);
      if (error) throw new Error(error.message);
    }
    return;
  }

  const members = readJson(LOCAL_MEMBERS_KEY, []);
  if (ledger.ownerId === user.id) {
    writeJson(LOCAL_LEDGERS_KEY, readJson(LOCAL_LEDGERS_KEY, []).filter((l) => l.id !== ledger.id));
    writeJson(LOCAL_MEMBERS_KEY, members.filter((m) => m.ledgerId !== ledger.id));
    writeJson(LOCAL_BILLS_KEY, readJson(LOCAL_BILLS_KEY, []).filter((b) => b.ledgerId !== ledger.id));
  } else {
    writeJson(LOCAL_MEMBERS_KEY, members.filter((m) => !(m.ledgerId === ledger.id && m.userId === user.id)));
  }
  notifyLocalChange("ledger_updated");
}

export async function getLedgerMembers(ledgerId) {
  if (!ledgerId || ledgerId === "all") return [];

  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    const { data, error } = await supabase
      .from("ledger_members")
      .select("user_id, role, profiles ( display_name, username )")
      .eq("ledger_id", ledgerId);
    if (error) throw new Error(error.message);
    return (data || []).map((row) => ({
      id: row.user_id,
      role: row.role,
      displayName: row.profiles?.display_name || row.profiles?.username || "Member",
      username: row.profiles?.username || null
    }));
  }

  const members = readJson(LOCAL_MEMBERS_KEY, []).filter((m) => m.ledgerId === ledgerId);
  const profiles = readJson(LOCAL_PROFILES_KEY, {});
  return members.map((m) => ({
    id: m.userId,
    role: m.role,
    displayName: profiles[m.userId]?.displayName || "Member",
    username: profiles[m.userId]?.username || null
  }));
}

// =============================================================================
// Bills (Collaborative CRUD + Real-Time Subscriptions)
// =============================================================================

export async function getBills(ledgerIds = null) {
  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    let query = supabase.from("bills").select("*").order("created_at", { ascending: false });
    if (Array.isArray(ledgerIds) && ledgerIds.length > 0) {
      query = query.in("ledger_id", ledgerIds);
    }
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return (data || []).map(mapBillRow);
  }

  const bills = readJson(LOCAL_BILLS_KEY, []).map(mapBillRow);
  const allowed = Array.isArray(ledgerIds) ? new Set(ledgerIds) : null;
  return bills
    .filter((b) => !allowed || allowed.has(b.ledgerId))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function getBill(id) {
  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    const { data, error } = await supabase.from("bills").select("*").eq("id", id).maybeSingle();
    if (error) throw new Error(error.message);
    return data ? mapBillRow(data) : null;
  }

  const bills = readJson(LOCAL_BILLS_KEY, []);
  const found = bills.find((b) => b.id === id);
  return found ? mapBillRow(found) : null;
}

export async function upsertBill(bill, user) {
  const normalized = {
    ...clone(bill),
    createdBy: bill.createdBy || user.id,
    createdByName: bill.createdByName || user.displayName || "Member",
    createdAt: bill.createdAt || Date.now(),
    settledAt: bill.settledAt ?? null
  };

  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    const payload = toBillRow(normalized, user);
    const { data, error } = await supabase.from("bills").upsert(payload, { onConflict: "id" }).select().single();
    if (error) throw new Error(error.message);
    return mapBillRow(data);
  }

  const bills = readJson(LOCAL_BILLS_KEY, []);
  const index = bills.findIndex((item) => item.id === normalized.id);
  if (index >= 0) bills[index] = normalized;
  else bills.unshift(normalized);
  writeJson(LOCAL_BILLS_KEY, bills);
  notifyLocalChange("bill_upserted");
  return normalized;
}

export async function deleteBill(id, ledger, user) {
  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    const { error } = await supabase.from("bills").delete().eq("id", id);
    if (error) throw new Error(error.message);
    return;
  }

  const bills = readJson(LOCAL_BILLS_KEY, []);
  const target = bills.find((b) => b.id === id);
  if (!target) return;
  const isOwner = ledger && ledger.ownerId === user.id;
  if (target.createdBy !== user.id && !isOwner) {
    throw new Error("Only the bill creator or group owner can delete this bill.");
  }
  writeJson(LOCAL_BILLS_KEY, bills.filter((b) => b.id !== id));
  notifyLocalChange("bill_deleted");
}

export function canDeleteBill(bill, ledger, user) {
  if (!bill || !user) return false;
  if (bill.createdBy === user.id) return true;
  if (ledger && ledger.ownerId === user.id) return true;
  return false;
}

export async function subscribeToSync(onChange, onStatus) {
  if (isCloudEnabled()) {
    const supabase = await getSupabase();
    const channel = supabase
      .channel(`billsnap-live-${Math.random().toString(16).slice(2, 8)}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "bills" }, (payload) => onChange({ table: "bills", payload }))
      .on("postgres_changes", { event: "*", schema: "public", table: "ledger_members" }, (payload) => onChange({ table: "ledger_members", payload }))
      .on("postgres_changes", { event: "*", schema: "public", table: "ledgers" }, (payload) => onChange({ table: "ledgers", payload }))
      .subscribe((status) => {
        if (onStatus) onStatus(status === "SUBSCRIBED" ? "live" : status === "CLOSED" ? "offline" : "syncing");
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }

  if (onStatus) onStatus("local");
  const handleStorage = (event) => {
    if ([LOCAL_BILLS_KEY, LOCAL_LEDGERS_KEY, LOCAL_MEMBERS_KEY, LOCAL_PROFILES_KEY].includes(event.key)) {
      onChange({ table: event.key });
    }
  };
  const handleBroadcast = (event) => onChange({ table: event.data?.reason || "broadcast" });

  window.addEventListener("storage", handleStorage);
  syncChannel?.addEventListener("message", handleBroadcast);

  return () => {
    window.removeEventListener("storage", handleStorage);
    syncChannel?.removeEventListener("message", handleBroadcast);
  };
}
