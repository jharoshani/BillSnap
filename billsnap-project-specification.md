# BILLSNAP_PROJECT_SPEC.md

## 1. Project Overview

**BillSnap** is a minimalist, responsive, INR-only (`₹`) expense-splitting web application. Users can create a username or email account and organize bills into groups. The app supports a browser-only Local Preview and optional Supabase cloud sync. New groups are currently accessible only to their creator; there is no invite or join flow.

---

## 2. Tech Stack (Free-Tier MVP)

* **Frontend:** Vanilla HTML5, CSS3, JavaScript (ES Modules) — no build tools required.
* **Authentication & Database:** Supabase Free Plan
  * **Supabase Auth:** Username/password (mapped to an internal email) and email/password. Every account receives a unique public username. Phone/SMS and anonymous authentication are intentionally excluded.
  * **Supabase Database:** PostgreSQL tables for profiles, ledgers, ledger members, and bills, protected with Row Level Security (RLS). Usernames are unique without case sensitivity.
  * **Realtime:** Supabase Realtime updates for bills and ledger changes.
* **Local Preview:** Browser `localStorage` with cross-tab notifications; data is local to that browser and is not cloud authentication or a secure shared account.
* **Hosting:** GitHub Pages or Cloudflare Pages. Configure the deployed HTTPS URL in Supabase Auth settings for cloud use.

---

## 3. Brand Identity & Visual Design

* **Style:** `@billsnap_minimal_monochrome` — minimalist flat vector identity with crisp geometric precision, high-contrast dark/light surfaces, and subtle status accents.
* **Logo:** User-provided geometric **"B"** mark with a white B, black background, and an emerald-to-amber receipt detail. Display the `BillSnap` wordmark next to the icon.
* **Typography:** `Inter` (Bold `700` for headings/amounts, Regular `400` / Medium `500` for body and labels).
* **Color Palette:**
  * **Light Mode:**
    * Background: `#FAFAFA`
    * Card Surface: `#FFFFFF`
    * Primary Text: `#111113`
    * Borders: `#E4E4E7`
  * **Dark Mode (Default Showcase):**
    * Background: `#0E0E10`
    * Card Surface: `#18181B`
    * Primary Text: `#F4F4F5`
    * Borders: `#27272A`
  * **Status Accents:**
    * Pending / Unsettled: `#F59E0B` (muted amber)
    * Settled / Paid: `#10B981` (soft emerald green)
    * Danger / Delete: `#EF4444` (soft red)
* **Theme Toggle:** Sun/Moon toggle in the header; persist user preference in `localStorage` (`billsnap_theme`).
* **Micro-Animations:**
  * Card hover lift (`transform: translateY(-2px)`).
  * Fade-in + slide-up animation for new bill cards and modals.
  * Animated strikethrough + subtle check pulse when a participant is marked as paid.
  * Live progress bar transition as remaining balance drops.
  * Smooth slide-out/fade-out exit animation when a fully settled bill moves to History.

---

## 4. File Structure

```text
billsnap/
├── assets/
│   └── logo-b.png          # White B and gradient receipt on black
├── index.html              # Username and email sign-in
├── home.html               # Home page: Unsettled Payment Cards + Quick Add Bill
├── history.html            # History page: Settled Bills log + search/reopen/delete
├── css/
│   └── styles.css          # Dark/Light theme tokens, responsive layouts, animations
├── js/
│   ├── config.js           # Optional Supabase project URL and public anon key
│   ├── supabase.js         # Supabase client initialization
│   ├── auth.js             # Local/cloud sign-in and session guard
│   ├── login.js            # Sign-in, email reset, and username recovery flows
│   ├── password-toggle.js  # Accessible password visibility controls
│   ├── storage.js          # Local/Supabase ledger and bill persistence
│   ├── workspace.js        # Account/password actions, sync badge, and ledger UI
│   ├── username-suggestions.js # Unique handle suggestions
│   ├── splitMath.js        # Equal, Exact (₹), and Percentage (%) split calculators
│   ├── home.js             # Quick Add Bill form, unsettled cards, partial mark-as-paid
│   └── history.js          # Fetch settled bills, search filter, delete/reopen actions
├── supabase/
│   ├── schema.sql          # Tables, RLS policies, recovery code hashes, and RPCs
│   ├── config.toml         # Recovery Edge Function JWT configuration
│   └── functions/
│       └── recovery-code/index.ts # Username recovery code issuance/reset
├── SETUP_SUPABASE.md       # Steps to enable optional cloud sync
└── billsnap-project-specification.md
```

---

## 5. Responsive Layout & Navigation

### Desktop Layout (`home.html` & `history.html`)

* **Header:**
  * **Left:** `B` logo icon + `BillSnap` text label.
  * **Center:** Navigation tabs (**Home** | **History**) with active underline indicator.
  * **Right:** Sync-status badge, account menu (identity, password and recovery options, sign out), and Theme Toggle (Sun/Moon).
* **Group Switcher:** Select All or a group, or create a group. Existing group settings show members; adding new members is not currently supported.
* **Main Content (`home.html`):**
  * Left/Center Grid: **Unsettled Payment Cards** (e.g., *Goa trip*, *Dinner at Koramangala*).
  * Right Side Panel: **Quick Add Bill** form for instant entry without leaving the screen (also accessible via `+ Add Bill` button).

### Mobile Layout (`home.html` & `history.html`)

* **Compact Header:** `B` logo and BillSnap wordmark on the left; sync status, account menu, and Theme Toggle on the right.
* **Tab Switcher:** Full-width **Home | History** bar directly beneath the header.
* **Cards:** Vertically stacked full-width unsettled payment cards with progress bar showing remaining amount to collect.
* **Action Button:** Floating emerald `+ Add Bill` button in the bottom-right corner that opens the Quick Add Bill sheet/modal.

---

## 6. Core Features & Calculation Logic

### A. Login Page (`index.html`)

* Clean centered monochrome card featuring the **B** logo and Local Preview / Live Cloud status.
* Sign-in tabs: **Username** and **Email**.
* Username and email accounts use password sign-in.
* Every account has a unique public username in the format `Name/123` or `Name/09872`. When a user enters a name, suggest several available numeric-suffix options. In Local Preview, uniqueness is limited to accounts stored in that browser; Supabase enforces it across cloud accounts.
* Email accounts can request a password-reset link. Reset links are sent by Supabase and return to a new-password form in BillSnap.
* Username accounts receive a one-time recovery code when created. Using it resets the password and rotates the code; signed-in users can generate a replacement.
* Signed-in accounts can change their password after confirming the current password.
* Automatically redirects signed-in users to `home.html`.

### B. Home Page (`home.html`)

* Shows **Unsettled Payment Cards** only.
* **Example Card Format:**
  * **Topic:** `Goa trip`  |  **Status Badge:** `Unsettled`
  * **Date:** e.g., `Dec 22, 2026`
  * **Total Amount:** `₹24,000`  |  **Paid by:** `David`
  * **Participants Breakdown:**
    * `1. David — ₹8,000` `[Paid]`
    * `2. Rohit — ₹8,000` `[Mark Paid]`
    * `3. Young d — ₹8,000` `[Mark Paid]`
  * **Progress Footer:** `Remaining: ₹16,000 to collect` with animated progress bar.
* **Quick Add Bill Form:**
  * **Topic:** Text input (e.g., `Goa trip`).
  * **Total Amount (`₹`):** Numeric input (e.g., `24000`).
  * **Paid By:** Select/input who paid upfront (auto-marks them as `paid: true`).
  * **Split Mode Tabs:**
    1. **Equal:** Divides `Total ÷ N` participants. Handles `₹1` rounding remainders cleanly on the last participant so shares always sum to the exact total.
    2. **Exact (`₹`):** Custom rupee values per person with live validation (`₹X left to assign` or `Total matched ✓`).
    3. **Percentage (`%`):** Custom percentage per person with live INR preview and validation (`Must equal 100%`).
  * **Participants List:** Simple numbered rows (`1. David`, `2. Rohit`, `3. Young d`) with `+ Add person` and remove `×` buttons.
* **Auto-Archive Rule:**
  * Supports **partial settlements** (mark one friend paid while others remain pending).
  * Once all participants on a bill are marked **Paid**, set `status: "settled"` and `settledAt`, play the slide-out animation, and move the bill to `history.html`.
* **Groups:** Bills belong to a group. Accounts start without a group and must create one before adding bills. Existing groups and memberships are preserved; groups with existing members see live cloud updates when Supabase is configured. New members cannot currently be added. Local Preview supports local browser data and same-browser tabs.

### C. History Page (`history.html`)

* Dedicated page showing all **Settled Bills**, sorted newest first.
* Search bar to filter by topic name.
* Displays Topic, Total (`₹`), Paid by, Date settled, and full participant breakdown.
* Actions: **Reopen** (moves bill back to Home as unsettled) or **Delete** (with confirmation modal).

---

## 7. Supabase Data Model

The full schema and security policies are defined in `supabase/schema.sql`. It creates:

* `profiles`: display names and unique usernames. Username uniqueness is case-insensitive.
* `recovery_codes`: salted recovery-code hashes for username accounts; protected from direct client access and managed by a Supabase Edge Function.
* `ledgers`: named bill groups and their owners. Former Personal ledgers are ordinary groups; invite codes are not used.
* `ledger_members`: membership and owner/member roles.
* `bills`: bill details, participant breakdown, creator, ledger, and settlement timestamps.

All tables use Row Level Security. Members can access bills only in groups they belong to; bill creators and group owners can delete bills. Group creation uses an authenticated database function; adding members is not currently supported. In Local Preview, equivalent records are stored in browser `localStorage`.

## 8. Setup and Build Sequence

1. Run the app from `localhost` for Local Preview; do not treat Local Preview accounts as production authentication.
2. To enable cloud mode, create a Supabase project and follow `SETUP_SUPABASE.md`.
3. Run `supabase/schema.sql` in the Supabase SQL Editor; re-run it after schema updates.
4. Add the Supabase project URL and public anon key to `js/config.js`; never put a service-role key in the frontend.
5. Keep anonymous sign-ins disabled. Username/password sign-up requires Supabase email confirmation to be disabled because usernames use an internal, non-deliverable email address.
6. Configure the deployed HTTPS URL and password-reset redirect in Supabase Auth URL settings.
7. Deploy the `recovery-code` Edge Function using the Supabase CLI; see `SETUP_SUPABASE.md`.
8. Test signup, email reset, username recovery, password changes, group creation, RLS behavior, and live sync for groups that already have members before sharing the deployed app.