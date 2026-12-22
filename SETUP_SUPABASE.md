# Connecting BillSnap to Supabase

BillSnap works right away in **Local Mode** (with cross-tab sync). Configure Supabase for groups, email reset links, and cloud username recovery. Supabase quotas and email limits can change; confirm current plan limits before relying on them.

---

## 1. Create a Free Supabase Project
1. Go to [supabase.com](https://supabase.com) and sign in with **GitHub** (no Google account or credit card required).
2. Click **New project**:
   - Name: `billsnap`
   - Database Password: pick a strong password and save it
   - Region: choose the closest region (e.g. **Mumbai / `ap-south-1`** for India)
   - Plan: **Free** (50,000 MAUs, 500 MB database, built-in Realtime)
3. Wait ~1 minute for the project to finish provisioning.

---

## 2. Run the Database & Security Schema
1. In the Supabase Dashboard, open **SQL Editor → New query**.
2. Open [`supabase/schema.sql`](./supabase/schema.sql) from this repo, copy everything, paste it into the SQL Editor, and click **Run**. Re-run the updated script after BillSnap schema changes.
3. This creates:
   - `profiles`, `ledgers`, `ledger_members`, `bills`, and `recovery_codes` tables
   - A secure group-creation RPC (`create_ledger_with_owner`)
   - Collaborative **Row Level Security (RLS)** rules:
     - Any group member can view, add, edit, and toggle paid status on bills in that group
     - Only the **bill creator** or **group owner** can delete a bill
   - **Realtime** broadcasts on `bills`, `ledgers`, and `ledger_members`

Re-running the schema on an existing BillSnap database preserves ledgers, bills, and memberships, but converts former Personal ledgers into ordinary groups and removes the old invite-code fields and RPCs. Existing invite links stop working. New members cannot currently be added.

Local Preview also preserves existing groups and bills, treating former Personal ledgers as ordinary groups and stripping their old invite fields. Legacy bills from before groups existed are moved into the first group created.

## 3. Configure Auth (Username + Email, Zero Google)
Go to **Authentication → Sign In / Providers**:

1. **Email Provider** (powers both **Username + Password** and **Email + Password**):
   - Make sure **Email** is **Enabled**.
   - **Turn OFF `Confirm email`** so Username + Password accounts can sign in immediately without email confirmation.
   - Click **Save**.
2. **Anonymous Sign-Ins**: Leave **disabled**. BillSnap no longer supports anonymous accounts; existing anonymous sessions are signed out when BillSnap loads. Their cloud records are not deleted, but anonymous accounts can no longer sign in through BillSnap.
3. **Google / Phone**: Leave **disabled** (zero Google, zero SMS fees).

## Unique usernames

Username and email accounts receive a public username such as `David/189` or `David/09872`. Sign-up shows available suffix suggestions. `supabase/schema.sql` adds the username lookup/suggestion functions and a case-insensitive unique index. Cloud uniqueness is global; Local Preview checks accounts saved in the current browser only.

## Password recovery and password changes

### Email accounts

Email accounts can use **Forgot password?** to request a Supabase reset email. The link returns to BillSnap and opens the new-password form. In **Authentication → URL Configuration**, add the deployed BillSnap URL (including `index.html?mode=reset`) to the redirect allow list and set the site's Site URL. Email delivery uses Supabase's configured mail service; its limits are plan-dependent. Configure SMTP only after checking the provider's current pricing and sending limits.

### Username accounts

Username accounts do not have a real inbox. BillSnap displays a high-entropy one-time recovery code after registration or username upgrade. Save it securely; using it resets the password and replaces the code. While signed in, **Account → Generate recovery code** rotates the code and invalidates the previous one. Recovery attempts are locked temporarily after repeated failures.

Deploy the Edge Function from the project root using the Supabase CLI:

```bash
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase functions deploy recovery-code
```

The function's public reset endpoint is configured with JWT verification disabled in `supabase/config.toml` because reset users are not signed in; the function verifies signed-in identity itself before issuing or rotating a code. The function uses Supabase's server-injected service-role secret. **Never copy the service-role key into `js/config.js` or browser code.**

### Change password and Local Preview

Signed-in Username and Email accounts can change their password from **Account → Change password** after confirming their current password. In Local Preview this updates only the account record saved in that browser. Local username recovery codes are also browser-local; they are stored as salted hashes and cannot recover an account in a different browser. Email reset links require Supabase Cloud Mode.

---

## 4. Paste Your 2 Project Keys Into `js/config.js`
1. Go to **Project Settings → API** in Supabase.
2. Copy:
   - **Project URL** (looks like `https://xxxxxxxx.supabase.co`)
   - **anon / public key** (safe for frontend code — RLS rules protect all user data!)
3. Open [`js/config.js`](./js/config.js) and paste them:

```js
export const SUPABASE_URL = "https://xxxxxxxx.supabase.co";
export const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...";
```

---

## 5. Run & Test Groups
Run a local server (ES modules require HTTP, not double-clicking `file://`):

```bash
python3 -m http.server 8000
```

Open `http://localhost:8000`:
1. Create **Account A** (e.g. username `roshani`).
2. Create a group such as *Goa Trip* before adding a bill.
3. Add a bill or click **Mark Paid** to verify group bills and settlement behavior.

Groups with existing members continue to sync their bills live. There is currently no invite or join flow for adding new members.

---

## Good to Know
- **Hosting:** Deploy for free on **Cloudflare Pages** or **GitHub Pages** (HTTPS is enabled automatically).
- **Free Tier Inactivity:** Supabase pauses free projects after 7 days with zero activity; you can unpause in 1 click from the Supabase dashboard.
- **Recovery codes are shown once:** Store them in a password manager or another private place. If one is lost, sign in and generate a replacement.
