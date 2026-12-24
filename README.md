# BillSnap

BillSnap is a mobile-friendly expense sharing app with separate React and FastAPI applications. User, group, invitation, expense, event, and settlement data is stored in MongoDB.

## Features

- Email one-time-code sign-in through Brevo, with JWT access tokens and revocable refresh sessions.
- Group rosters include registered users and email-only guests. Each guest gets an individual invite link on demand; links are reusable by that email address and expire after 24 hours.
- Members can remove other non-owner members, but not themselves or the owner. Removal revokes outstanding invite links while retaining past expenses and balances.
- Group expense creation, editing, deletion, event history, and 20-entry pagination. Registered users and guests can be payers and split participants.
- Integer-based expense splitting and simplified suggested transfers.
- Settlement records for each suggested transfer completed through “Settle all”, after an in-app confirmation that previews the transfers.
- Responsive dark/light interface.

## Project structure

```text
frontend/                 React + Vite client
backend/app/              FastAPI API
backend/tests/            Balance calculation tests
assets/logo-b.png         BillSnap logo
render.yaml               Render services
IMPLEMENTATION_PLAN.md    Product and implementation plan
```

## Local development

Use Python 3.12 and Node.js 20 or newer.

1. Create a MongoDB Atlas database and a Brevo API key. Configure an approved sender email in Brevo.
2. Copy `backend/.env.example` to `backend/.env`; replace its placeholders and fill in `MONGO_URI`, `JWT_SECRET_KEY`, `BREVO_API_KEY`, and `BREVO_SENDER_EMAIL`. Keep `backend/.env` private and do not commit credentials.
3. In `backend/.env`, keep `FRONTEND_URL=http://localhost:5173` and `CORS_ORIGINS=http://localhost:5173`.
4. Start the API:

   ```bash
   cd backend
   python3.12 -m venv .venv
   source .venv/bin/activate
   pip install -r requirements.txt
   uvicorn app.main:app --reload --port 8000
   ```

5. In another terminal, start the frontend:

   ```bash
   cd frontend
   cp .env.example .env
   npm install
   npm run dev
   ```

6. Open `http://localhost:5173`. The API health endpoint is `http://localhost:8000/health`.

To invite an unregistered group member, add their email to the group. They appear in the member list immediately; use **Invite** next to their name to generate a recipient-specific, 24-hour link and copy it. When they sign up through that link, their account attaches to the existing group member, preserving the member’s expense and balance history.

Run backend calculation tests from `backend/`:

```bash
python3.12 -m unittest discover -s tests
```

## Render deployment

The Render blueprint defines two services. Create them from `render.yaml`, then set:

- **API service:** `MONGO_URI`, `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `FRONTEND_URL`, and `CORS_ORIGINS`.
- **Frontend static site:** `VITE_API_URL`.

Use the deployed static-site URL for both the API's `FRONTEND_URL` and `CORS_ORIGINS`, and the API service URL for the frontend's `VITE_API_URL` (include `https://`). Redeploy the frontend after changing its build-time variable. Keep `COOKIE_SECURE=true` and `COOKIE_SAMESITE=none` in production. Do not put database or email credentials in frontend variables.

## Fresh database

The application creates the required MongoDB indexes at API startup. Start with an empty database; no existing browser or hosted data is imported.
