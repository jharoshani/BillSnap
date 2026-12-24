import React, { createContext, useContext, useEffect, useState } from "react";
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, formatDate, formatRupees, localToday, refreshSession } from "./api.js";

const AuthContext = createContext(null);
const useAuth = () => useContext(AuthContext);

function App() {
  const [user, setUser] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);

  useEffect(() => {
    refreshSession()
      .then((session) => setUser(session?.user || null))
      .catch(() => setUser(null))
      .finally(() => setCheckingSession(false));
  }, []);

  async function signOut() {
    try {
      await api("/auth/logout", { method: "POST" });
    } catch (error) {
      window.alert(error.message || "Could not contact the server to end the session.");
    } finally {
      setUser(null);
    }
  }

  return (
    <AuthContext.Provider value={{ user, setUser, checkingSession, signOut }}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/join" element={<JoinPage />} />
        <Route path="/" element={<Protected><GroupsPage /></Protected>} />
        <Route path="/groups" element={<Protected><GroupsPage /></Protected>} />
        <Route path="/groups/:groupId" element={<Protected><GroupPage /></Protected>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AuthContext.Provider>
  );
}

function Protected({ children }) {
  const { user, checkingSession } = useAuth();
  const location = useLocation();
  if (checkingSession) return <CenteredMessage>Loading your workspace…</CenteredMessage>;
  if (!user) return <Navigate to="/login" state={{ from: location }} replace />;
  return <>{children}</>;
}

function CenteredMessage({ children }) {
  return <main className="centered-message"><span className="spinner" />{children}</main>;
}

function Brand() {
  return <Link className="brand" to="/"><img src="/logo-b.png" alt="" /><span>BillSnap</span></Link>;
}

function Header() {
  const { user, signOut } = useAuth();
  const [theme, setTheme] = useState(() => localStorage.getItem("billsnap_theme") || "dark");
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("billsnap_theme", theme);
  }, [theme]);

  return (
    <header className="app-header">
      <Brand />
      <nav><Link to="/groups">Groups</Link></nav>
      <div className="header-actions">
        <span className="user-label">{user?.display_name}</span>
        <button className="icon-button" type="button" aria-label="Toggle theme" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
          {theme === "dark" ? "☀" : "☾"}
        </button>
        <button className="secondary-button" type="button" onClick={signOut}>Sign out</button>
      </div>
    </header>
  );
}

function LoginPage() {
  const { user, setUser, checkingSession } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const inviteToken = searchParams.get("invite");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState("email");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [newUser, setNewUser] = useState(null);
  const [displayName, setDisplayName] = useState("");
  const [inviteDetails, setInviteDetails] = useState(null);
  const [inviteLoading, setInviteLoading] = useState(Boolean(inviteToken));

  useEffect(() => {
    if (!checkingSession && user && !newUser) navigate("/", { replace: true });
  }, [checkingSession, navigate, newUser, user]);

  useEffect(() => {
    if (!inviteToken) return undefined;
    let active = true;
    setInviteLoading(true);
    api("/invitations/lookup", {
      method: "POST",
      skipRefresh: true,
      body: JSON.stringify({ token: inviteToken })
    }).then((details) => {
      if (!active) return;
      setInviteDetails(details);
      setEmail(details.email);
      setError("");
    }).catch((lookupError) => {
      if (active) setError(lookupError.message);
    }).finally(() => {
      if (active) setInviteLoading(false);
    });
    return () => { active = false; };
  }, [inviteToken]);

  async function sendCode(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api("/auth/request-otp", {
        method: "POST",
        skipRefresh: true,
        body: JSON.stringify({ email })
      });
      setStep("code");
      setNotice(`Enter the 6-digit code sent to ${email.trim()}.`);
    } catch (sendError) {
      setError(sendError.message);
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await api("/auth/verify-otp", {
        method: "POST",
        skipRefresh: true,
        body: JSON.stringify({
          email,
          code,
          ...(inviteToken ? { invite_token: inviteToken } : {})
        })
      });
      setUser(result.user);
      if (result.is_new_user) {
        setDisplayName("");
        setNewUser(result.user);
      } else if (result.joined_group_id) {
        navigate(`/groups/${result.joined_group_id}`, { replace: true });
      } else {
        navigate("/", { replace: true });
      }
    } catch (verifyError) {
      setError(verifyError.message);
    } finally {
      setBusy(false);
    }
  }

  async function saveName(event) {
    event.preventDefault();
    try {
      const result = await api("/auth/profile", {
        method: "PATCH",
        body: JSON.stringify({ display_name: displayName })
      });
      setUser(result.user);
    } catch (nameError) {
      setError(nameError.message);
      return;
    }
    finishLogin();
  }

  function finishLogin() {
    setNewUser(null);
    navigate("/", { replace: true });
  }

  if (checkingSession) return <CenteredMessage>Checking your session…</CenteredMessage>;
  if (user && !newUser) return <CenteredMessage>Opening your workspace…</CenteredMessage>;

  return (
    <main className="auth-page">
      <section className="auth-card">
        <Brand />
        <p className="eyebrow">SPLIT BILLS, NOT FRIENDSHIPS</p>
        <h1>Sign in with email</h1>
        <p className="muted">We’ll send you a one-time verification code. New here? Your account is created when you verify.</p>
        {inviteToken && <p className="notice">
          {inviteLoading ? "Checking your invite…" : inviteDetails
            ? `You’re invited to ${inviteDetails.group_name} as ${inviteDetails.email}. Verify that email to join.`
            : "This invite could not be verified."}
        </p>}
        {step === "email" ? (
          <form onSubmit={sendCode} className="form-stack">
            <label>Email address<input autoComplete="email" type="email" required maxLength="254" readOnly={Boolean(inviteToken && inviteDetails)} disabled={Boolean(inviteToken && inviteLoading)} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" /></label>
            <Feedback error={error} notice={notice} />
            <button className="primary-button full-width" disabled={busy || Boolean(inviteToken && (inviteLoading || !inviteDetails))}>{busy ? "Sending…" : "Continue with email"}</button>
          </form>
        ) : (
          <form onSubmit={verifyCode} className="form-stack">
            <label>6-digit code<input autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength="6" required value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="000000" /></label>
            <Feedback error={error} notice={notice} />
            <button className="primary-button full-width" disabled={busy}>{busy ? "Verifying…" : "Verify and sign in"}</button>
            {!inviteToken && <button className="text-button" type="button" onClick={() => { setStep("email"); setCode(""); setError(""); }}>Use a different email</button>}
          </form>
        )}
      </section>
      {newUser && (
        <div className="modal-backdrop">
          <form className="modal-card form-stack" onSubmit={saveName}>
            <div className="modal-heading"><div><p className="eyebrow">WELCOME TO BILLSNAP</p><h2>Add your name?</h2></div></div>
            <p className="muted">You can add or change this later. Otherwise, we’ll use the first part of your email.</p>
            <label>Name<input autoFocus maxLength="64" value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder={newUser.email.split("@")[0]} /></label>
            <Feedback error={error} />
            <div className="button-row">
              <button className="secondary-button" type="button" onClick={finishLogin}>Skip for now</button>
              <button className="primary-button" disabled={!displayName.trim()}>Save name</button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}

function Feedback({ error, notice }) {
  return <>
    {error && <p className="feedback error" role="alert">{error}</p>}
    {notice && <p className="feedback notice" role="status">{notice}</p>}
  </>;
}

function GroupsPage() {
  const [groups, setGroups] = useState([]);
  const [name, setName] = useState("");
  const [emails, setEmails] = useState("");
  const [invites, setInvites] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  async function loadGroups() {
    const result = await api("/groups");
    setGroups(result.groups);
  }

  useEffect(() => {
    loadGroups().catch((loadError) => setError(loadError.message)).finally(() => setLoading(false));
  }, []);

  async function createGroup(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setInvites([]);
    const memberEmails = [...new Set(emails.split(/[\s,;]+/).map((item) => item.trim().toLowerCase()).filter(Boolean))];
    try {
      const result = await api("/groups", {
        method: "POST",
        body: JSON.stringify({ name, member_emails: memberEmails })
      });
      setName("");
      setEmails("");
      setInvites(result.invites.filter((item) => item.invite_url));
      await loadGroups();
    } catch (createError) {
      setError(createError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell>
      <main className="page-shell">
        <div className="page-heading"><div><p className="eyebrow">YOUR WORKSPACE</p><h1>Groups</h1><p className="muted">Create a group to start sharing expenses.</p></div></div>
        <div className="groups-layout">
          <section className="group-list">
            {loading ? <div className="empty-state">Loading groups…</div> : groups.length === 0 ? (
              <div className="empty-state"><strong>No groups yet</strong>Create your first group to keep shared expenses together.</div>
            ) : groups.map((group) => (
              <Link className="group-card" to={`/groups/${group.id}`} key={group.id}>
                <div className="group-card-head"><h2>{group.name}</h2><span className="arrow">↗</span></div>
                <p>{group.role === "owner" ? "You created this group" : "Group member"}</p>
                <div className={`net-balance ${Number(group.net_amount) < 0 ? "negative" : Number(group.net_amount) > 0 ? "positive" : ""}`}>
                  {Number(group.net_amount) < 0 ? `You owe ${formatRupees(-Number(group.net_amount))}` : Number(group.net_amount) > 0 ? `You are owed ${formatRupees(group.net_amount)}` : "All settled"}
                </div>
                {group.suggested_transfers?.length > 0 && <small>{group.suggested_transfers.length} suggested settlement{group.suggested_transfers.length === 1 ? "" : "s"}</small>}
              </Link>
            ))}
          </section>
          <section className="panel create-panel">
            <p className="eyebrow">GET STARTED</p><h2>Create a group</h2>
            <form onSubmit={createGroup} className="form-stack">
              <label>Group name<input required maxLength="48" value={name} onChange={(event) => setName(event.target.value)} placeholder="Weekend trip" /></label>
              <label>Members’ emails <span className="label-optional">(optional)</span><textarea rows="3" value={emails} onChange={(event) => setEmails(event.target.value)} placeholder="friend@example.com, another@example.com" /></label>
              <p className="field-hint">Existing users are added now. Each email without an account gets its own 24-hour invite link.</p>
              <Feedback error={error} />
              <button className="primary-button" disabled={busy}>{busy ? "Creating…" : "Create group"}</button>
            </form>
            {invites.length > 0 && <div className="invite-links">
              <h3>Share these individual invites</h3>
              {invites.map((invite) => <InviteLink key={invite.email} invite={invite} />)}
            </div>}
          </section>
        </div>
      </main>
    </AppShell>
  );
}

function InviteLink({ invite }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  async function copy() {
    setError("");
    try {
      await navigator.clipboard.writeText(invite.invite_url);
      setCopied(true);
    } catch {
      setError("Copy failed. Select and copy the invite URL.");
    }
  }
  return <div className="invite-line"><span>{invite.email}</span><input className="invite-url" aria-label={`Invite link for ${invite.email}`} readOnly value={invite.invite_url} onFocus={(event) => event.target.select()} /><button className="secondary-button" type="button" onClick={copy}>{copied ? "Copied" : "Copy invite"}</button>{error && <small className="feedback error">{error}</small>}</div>;
}

function AppShell({ children }) {
  return <><Header />{children}</>;
}

function JoinPage() {
  const { user, checkingSession } = useAuth();
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const token = search.get("token");
  const [error, setError] = useState("");

  useEffect(() => {
    if (checkingSession) return;
    if (!token) {
      setError("This invite link is missing its token.");
      return;
    }
    if (!user) {
      navigate(`/login?invite=${encodeURIComponent(token)}`, { replace: true });
      return;
    }
    api("/invitations/accept", { method: "POST", body: JSON.stringify({ token }) })
      .then((result) => navigate(`/groups/${result.group_id}`, { replace: true }))
      .catch((joinError) => setError(joinError.message));
  }, [checkingSession, navigate, token, user]);

  return <CenteredMessage>{error || "Joining your group…"}{error && <Link to="/">Go to groups</Link>}</CenteredMessage>;
}

function GroupPage() {
  const { groupId } = useParams();
  const { user } = useAuth();
  const [group, setGroup] = useState(null);
  const [members, setMembers] = useState([]);
  const [pendingInvites, setPendingInvites] = useState([]);
  const [expenses, setExpenses] = useState([]);
  const [events, setEvents] = useState([]);
  const [balance, setBalance] = useState(null);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [totalExpenses, setTotalExpenses] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [memberEmail, setMemberEmail] = useState("");
  const [inviteResult, setInviteResult] = useState(null);
  const [editorExpense, setEditorExpense] = useState(null);
  const [settleDialogOpen, setSettleDialogOpen] = useState(false);
  const [settleError, setSettleError] = useState("");

  async function loadPage() {
    const [groupResult, memberResult, expenseResult, eventResult, balanceResult] = await Promise.all([
      api(`/groups/${groupId}`),
      api(`/groups/${groupId}/members`),
      api(`/groups/${groupId}/expenses?page=${page}`),
      api(`/groups/${groupId}/events?limit=50`),
      api(`/groups/${groupId}/balance`)
    ]);
    setGroup(groupResult.group);
    setMembers(memberResult.members);
    setPendingInvites(memberResult.pending_invites);
    setExpenses(expenseResult.expenses);
    setPages(Math.max(1, expenseResult.pages));
    setTotalExpenses(expenseResult.total);
    setEvents(eventResult.events);
    setBalance(balanceResult);
    setError("");
  }

  useEffect(() => {
    loadPage().catch((loadError) => setError(loadError.message));
  }, [groupId, page]);

  async function inviteByEmail(event) {
    event.preventDefault();
    setBusy(true);
    setInviteResult(null);
    try {
      const result = await api(`/groups/${groupId}/invites`, {
        method: "POST",
        body: JSON.stringify({ email: memberEmail })
      });
      setInviteResult(result);
      setMemberEmail("");
      await loadPage();
    } catch (inviteError) {
      setError(inviteError.message);
    } finally {
      setBusy(false);
    }
  }

  async function settleAll() {
    setSettleError("");
    setBusy(true);
    try {
      await api(`/groups/${groupId}/settle`, { method: "POST" });
      setSettleDialogOpen(false);
      await loadPage();
    } catch (settleError) {
      setSettleError(settleError.message);
    } finally {
      setBusy(false);
    }
  }

  async function removeExpense(expense) {
    if (!window.confirm(`Delete “${expense.topic}”? This will update group balances.`)) return;
    try {
      await api(`/groups/${groupId}/expenses/${expense.id}`, { method: "DELETE" });
      await loadPage();
    } catch (deleteError) {
      setError(deleteError.message);
    }
  }

  if (!group && !error) return <CenteredMessage>Loading group…</CenteredMessage>;
  if (!group) return <CenteredMessage>{error}<Link to="/">Back to groups</Link></CenteredMessage>;

  const transferList = balance?.user_transfers || [];
  return (
    <AppShell>
      <main className="page-shell">
        <div className="breadcrumb"><Link to="/">← Groups</Link></div>
        <div className="page-heading group-heading">
          <div><p className="eyebrow">GROUP</p><h1>{group.name}</h1><p className="muted">{members.length} member{members.length === 1 ? "" : "s"} · {totalExpenses} expense{totalExpenses === 1 ? "" : "s"}</p></div>
          <div className={`balance-card ${Number(balance?.net_amount) < 0 ? "negative" : Number(balance?.net_amount) > 0 ? "positive" : ""}`}>
            <span>Your balance</span>
            <strong>{Number(balance?.net_amount) < 0 ? `You owe ${formatRupees(-Number(balance.net_amount))}` : Number(balance?.net_amount) > 0 ? `Owed ${formatRupees(balance.net_amount)}` : "Settled"}</strong>
            {transferList.length > 0 && <button className="secondary-button" disabled={busy} onClick={() => { setSettleError(""); setSettleDialogOpen(true); }}>Settle all ({transferList.length})</button>}
          </div>
        </div>
        <Feedback error={error} />
        {transferList.length > 0 && <section className="panel transfer-panel">
          <div className="section-heading"><div><p className="eyebrow">SUGGESTED TRANSFERS</p><h2>Settle up</h2></div><span className="muted">Settle all records each transfer.</span></div>
          {transferList.map((transfer) => <div className="transfer-row" key={`${transfer.from_user_id}-${transfer.to_user_id}`}>
            <span>{transfer.from_user_id === user.id ? "You" : transfer.from_name} <span className="muted">pays</span> {transfer.to_user_id === user.id ? "you" : transfer.to_name}</span>
            <strong>{formatRupees(transfer.amount)}</strong>
          </div>)}
        </section>}
        <div className="group-grid">
          <section className="panel member-panel">
            <div className="section-heading"><div><p className="eyebrow">GROUP</p><h2>Members</h2></div></div>
            <ul className="member-list">{members.map((member) => <li key={member.id}><span className="avatar">{member.display_name.slice(0, 1).toUpperCase()}</span><span><strong>{member.display_name}</strong><small>{member.email}</small></span>{member.role === "owner" && <small className="role-tag">Owner</small>}</li>)}</ul>
            <form className="invite-form" onSubmit={inviteByEmail}>
              <label>Add by email<input type="email" maxLength="254" required value={memberEmail} onChange={(event) => setMemberEmail(event.target.value)} placeholder="friend@example.com" /></label>
              <button className="secondary-button" disabled={busy}>Add / invite</button>
            </form>
            {inviteResult && <div className="notice-box">
              {inviteResult.joined ? <span>Added {inviteResult.email} to the group.</span> : <InviteLink invite={inviteResult} />}
            </div>}
            {pendingInvites.length > 0 && <div className="pending-invites"><h3>Waiting to join</h3>
              {pendingInvites.map((invite) => <PendingInvite key={invite.id} invite={invite} groupId={groupId} onCreated={loadPage} />)}
            </div>}
          </section>
          <section className="panel activity-panel">
            <div className="section-heading"><div><p className="eyebrow">RECENT CHANGES</p><h2>Group activity</h2></div></div>
            {events.length === 0 ? <p className="muted">Activity will appear here.</p> : <ul className="activity-list">{events.map((event) => <li key={event.id}><span className="activity-dot" /><div><p>{event.summary}</p><small>{event.actor_name} · {new Date(event.created_at).toLocaleString()}</small></div></li>)}</ul>}
          </section>
        </div>
        <div className="section-heading expense-heading"><div><p className="eyebrow">SHARED SPENDING</p><h2>Expenses</h2></div><button className="primary-button" onClick={() => setEditorExpense({})}>+ New expense</button></div>
        <section className="expense-list">
          {expenses.length === 0 ? <div className="empty-state"><strong>No expenses yet</strong>Add your first expense for this group.</div> : expenses.map((expense) => <ExpenseCard key={expense.id} expense={expense} onEdit={() => setEditorExpense(expense)} onDelete={() => removeExpense(expense)} />)}
        </section>
        {pages > 1 && <div className="pagination"><button className="secondary-button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span>Page {page} of {pages}</span><button className="secondary-button" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></div>}
        <button className="floating-add" type="button" aria-label="Create expense" onClick={() => setEditorExpense({})}>+</button>
      </main>
      {editorExpense && <ExpenseEditor
        expense={editorExpense.id ? editorExpense : null}
        members={members}
        currentUser={user}
        onClose={() => setEditorExpense(null)}
        onSaved={async () => { setEditorExpense(null); await loadPage(); }}
      />}
      {settleDialogOpen && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) setSettleDialogOpen(false); }}>
        <section className="modal-card settlement-dialog" role="dialog" aria-modal="true" aria-labelledby="settle-dialog-title">
          <div className="modal-heading">
            <div><p className="eyebrow">CONFIRM SETTLEMENT</p><h2 id="settle-dialog-title">Settle all?</h2></div>
            <button className="icon-button" type="button" aria-label="Close" disabled={busy} onClick={() => setSettleDialogOpen(false)}>×</button>
          </div>
          <p className="muted">This records these suggested transfers as completed and updates the group balance.</p>
          <div className="settlement-list">
            {transferList.map((transfer) => <div className="settlement-item" key={`${transfer.from_user_id}-${transfer.to_user_id}`}>
              <span>{transfer.from_user_id === user.id ? "You" : transfer.from_name} <span className="muted">pays</span> {transfer.to_user_id === user.id ? "you" : transfer.to_name}</span>
              <strong>{formatRupees(transfer.amount)}</strong>
            </div>)}
          </div>
          <Feedback error={settleError} />
          <div className="button-row">
            <button className="secondary-button" type="button" disabled={busy} onClick={() => setSettleDialogOpen(false)}>Cancel</button>
            <button className="primary-button" type="button" disabled={busy || transferList.length === 0} onClick={settleAll}>{busy ? "Recording…" : "Confirm and settle"}</button>
          </div>
        </section>
      </div>}
    </AppShell>
  );
}

function PendingInvite({ invite, groupId, onCreated }) {
  const [created, setCreated] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function makeLink() {
    setBusy(true);
    setError("");
    try {
      const result = await api(`/groups/${groupId}/invites`, {
        method: "POST",
        body: JSON.stringify({ email: invite.email })
      });
      setCreated(result);
      await onCreated();
    } catch (createError) {
      setError(createError.message);
    } finally {
      setBusy(false);
    }
  }
  return <div className="pending-invite"><span>{invite.email}</span>{created?.invite_url ? <InviteLink invite={created} /> : <button className="text-button" type="button" disabled={busy} onClick={makeLink}>{busy ? "Creating…" : "Create a new 24-hour link"}</button>}{error && <Feedback error={error} />}</div>;
}

function ExpenseCard({ expense, onEdit, onDelete }) {
  return <article className="expense-card">
    <div className="expense-card-main"><div><h3>{expense.topic}</h3><p>{formatDate(expense.date)} · Paid by {expense.paid_by_name}</p><div className="split-summary">{expense.splits.map((split) => `${split.display_name} (${split.shares})`).join(" · ")}</div></div><strong>{formatRupees(expense.amount)}</strong></div>
    <div className="card-actions"><button className="text-button" onClick={onEdit}>Edit</button><button className="text-button danger-text" onClick={onDelete}>Delete</button></div>
  </article>;
}

function ExpenseEditor({ expense, members, currentUser, onClose, onSaved }) {
  const existingSplits = new Map((expense?.splits || []).map((item) => [item.user_id, item.shares]));
  const [topic, setTopic] = useState(expense?.topic || "");
  const [date, setDate] = useState(expense?.date || localToday());
  const [amount, setAmount] = useState(expense?.amount || "");
  const [paidBy, setPaidBy] = useState(expense?.paid_by_id || currentUser.id);
  const [shares, setShares] = useState(() => Object.fromEntries(members.map((member) => [
    member.id,
    existingSplits.has(member.id) ? String(existingSplits.get(member.id)) : expense ? "" : "1"
  ])));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const selectedIds = members.filter((member) => shares[member.id] !== "" && shares[member.id] != null).map((member) => member.id);
  const allSelected = members.length > 0 && selectedIds.length === members.length;

  function toggleAll() {
    if (allSelected) {
      setShares(Object.fromEntries(members.map((member) => [member.id, ""])));
    } else {
      setShares(Object.fromEntries(members.map((member) => [member.id, shares[member.id] === "" || shares[member.id] == null ? "1" : shares[member.id]])));
    }
  }

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const splits = members
      .filter((member) => shares[member.id] !== "" && shares[member.id] != null)
      .map((member) => ({ user_id: member.id, shares: Number(shares[member.id]) }));
    try {
      await api(`/groups/${expense?.group_id || window.location.pathname.split("/").pop()}/expenses${expense?.id ? `/${expense.id}` : ""}`, {
        method: expense?.id ? "PUT" : "POST",
        body: JSON.stringify({ topic, date, amount, paid_by_id: paidBy, splits })
      });
      await onSaved();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setBusy(false);
    }
  }

  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <form className="modal-card expense-editor form-stack" onSubmit={submit}>
      <div className="modal-heading"><div><p className="eyebrow">{expense?.id ? "UPDATE" : "NEW"}</p><h2>{expense?.id ? "Edit expense" : "Add expense"}</h2></div><button className="icon-button" type="button" aria-label="Close" onClick={onClose}>×</button></div>
      <label>Topic<input required maxLength="80" value={topic} onChange={(event) => setTopic(event.target.value)} placeholder="Dinner" /></label>
      <div className="form-row">
        <label>Date<input type="date" required max={localToday()} value={date} onChange={(event) => setDate(event.target.value)} /></label>
        <label>Value (₹)<input type="number" min="0.1" step="0.1" inputMode="decimal" required value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="1200.0" /></label>
      </div>
      <label>Paid by<select value={paidBy} onChange={(event) => setPaidBy(event.target.value)}>{members.map((member) => <option key={member.id} value={member.id}>{member.display_name}</option>)}</select></label>
      <div className="split-header"><label>Split between</label><button type="button" className="text-button" onClick={toggleAll}>{allSelected ? "Clear all" : "Select all"}</button></div>
      <div className="split-member-list">{members.map((member) => {
        const selected = shares[member.id] !== "" && shares[member.id] != null;
        return <div className="split-member" key={member.id}>
          <label className="check-label"><input type="checkbox" checked={selected} onChange={() => setShares((previous) => ({ ...previous, [member.id]: selected ? "" : "1" }))} /><span>{member.display_name}</span></label>
          {selected && <label className="share-input"><span>Shares</span><input type="number" min="0" step="1" inputMode="numeric" value={shares[member.id]} onChange={(event) => setShares((previous) => ({ ...previous, [member.id]: event.target.value }))} /></label>}
        </div>;
      })}</div>
      <p className="field-hint">Share counts are whole numbers; a member can have zero shares.</p>
      <Feedback error={error} />
      <div className="button-row"><button className="secondary-button" type="button" onClick={onClose}>Cancel</button><button className="primary-button" disabled={busy || selectedIds.length === 0}>{busy ? "Saving…" : expense?.id ? "Save changes" : "Create expense"}</button></div>
    </form>
  </div>;
}

export default App;
