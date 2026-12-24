# BillSnap Implementation Plan

## Product decisions

- Start with a fresh MongoDB database; do not migrate existing application data.
- Use MongoDB Atlas and deploy the frontend and API as separate Render services.
- Use one distinct invite link per invited email. Each link is reusable by that invitee until it expires 24 hours after creation. Invites to different people remain independent.
- Represent both signed-up users and email-only guests as group members. Guests can be expense payers and split participants before signup; signup through an invite attaches the account to that guest’s existing history.
- Removing a member revokes outstanding invite links and removes future access, while retaining historical expenses and balances. Members can remove other non-owner members, but not themselves or the owner.
- Settling records every suggested transfer as its own settlement transaction.
- Preserve the existing BillSnap logo and minimalist monochrome/emerald design direction.

## Target structure

```text
frontend/                 React + Vite application
backend/                  FastAPI application and tests
assets/logo-b.png         Existing logo
render.yaml               Frontend and backend Render services
IMPLEMENTATION_PLAN.md    This plan
```

## Implementation phases

1. **Replace the application scaffolding**
   - Create standalone frontend and backend applications.
   - Configure Render to build and run them independently.
   - Remove old application code, database configuration, and obsolete setup documentation.
2. **Build authentication**
   - Implement email OTP request and verification using Brevo.
   - Expire and rate-limit OTP challenges; store only OTP hashes.
   - Create users on first verified login, default the display name from the email prefix, and support an optional dismissible name prompt.
   - Issue JWT access tokens and maintain revocable server-side sessions.
3. **Build groups and invitations**
   - Store users, groups, active and archived memberships, email invitations, and invite tokens in MongoDB.
   - Show email-only guests in the group member roster immediately, with an on-demand individual invitation link.
   - Expire invite links after 24 hours, allow each link to be reused during that period, and auto-join the group after authentication.
   - Allow members to remove peers, protect the owner and current user, log removals, and preserve former members’ history and balances.
   - Require group membership for all group data access.
4. **Build expenses and group activity**
   - Support topic, date (today or earlier), amount to one decimal place, registered or guest payer, and registered or guest participants with integer shares.
   - Use integer money units to avoid floating-point arithmetic.
   - Paginate expense history at 20 entries per page.
   - Log expense creation, edits, and deletions as group-visible events.
5. **Build balances and settlements**
   - Calculate member net positions and simplify them into suggested transfers.
   - Recalculate after expense or settlement changes and show the current user's balance for each group on the home page.
   - On settle-all, record each applicable suggested transfer as an individual settlement and recalculate the remaining balances.
6. **Verify and document**
   - Add focused backend tests for OTP/session handling, invite isolation and expiry, expense validation, balance calculation, and settlements.
   - Add responsive UI states for login, groups, expenses, events, balances, and name entry.
   - Document local development, environment variables, Atlas setup, and Render deployment without including secrets.

## Security and deployment requirements

- Keep Brevo and MongoDB credentials in backend environment variables only.
- Configure CORS for the deployed frontend origin.
- Hash OTPs and invite tokens before storing them; never expose them in logs.
- Validate ownership, membership, dates, amounts, and share counts in the API, not only in the browser.
- Use Render health checks and a MongoDB connection check on API startup.
