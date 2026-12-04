# TravelX

TravelX is a multi-page travel discovery and booking demo. Page markup is stored in the HTML files, styles in `Front-end/css/`, and the destination/trip catalogs in `Front-end/data/destinations.json` and `Front-end/data/trips.json`.

## Run locally with JSON-backed accounts

Install Node.js, open a terminal in this project directory, and run:

```text
npm start
```

Then open `http://127.0.0.1:3002/`. Use this local server instead of VS Code Live Preview or Python's static server for registration and login: static file servers cannot write to project JSON files.

The Node server exposes the local authentication API and serves the website. It writes user accounts, salted PBKDF2 password verifiers, profile details, favorites, and bookings to `Front-end/data/users.json`, while mirroring the active account and page state in browser LocalStorage. The server does not expose `users.json` as a public static file. Other mutable demo data, including theme and newsletter subscriptions, remains in LocalStorage.

## Data files

The destination and trip catalogs are read from JSON files in `Front-end/data/`. `users.json` is the writable account store for the local server. Account-dependent data is synchronized to it when the server is running; browser LocalStorage acts as the local UI/session mirror. Local newsletter subscriptions and theme preferences remain in LocalStorage.

The local JSON-backed server does not send password-reset emails or process
payments. The Vercel deployment uses Postgres for account and session storage.

## Deploy on Vercel

Vercel serves the static site and routes `/api/*` to the serverless handler.
Serverless instances do not have persistent local files, so deployed account
data is stored in Postgres instead of `users.json`. The Neon project `frontend`
has a dedicated `travelxv2` branch for this deployment.

1. Set `DATABASE_URL_UNPOOLED` locally to the direct Postgres connection string
   and run `npm install`, then `npm run db:migrate`.
2. Add `DATABASE_URL` to the Vercel project's Production and Preview
   environment variables, using the pooled connection string for the Neon
   `travelxv2` branch. Keep both connection strings private.
3. Redeploy the Vercel project. New users should register again; local
   `users.json` data is intentionally not uploaded.

4. Configure password-reset email delivery through Resend:
   - Add and verify a domain you own in Resend, then create an API key.
   - Add `RESEND_API_KEY`, `EMAIL_FROM`, and `APP_BASE_URL` to the Vercel
     project's Production environment. `EMAIL_FROM` must use the verified
     domain, and `APP_BASE_URL` should be `https://travelxv2-lohq.vercel.app`
     (or the production domain configured for the site).
   - Redeploy after saving the variables. Do not put the API key in frontend
     code or share it in chat.

Password reset links expire after 30 minutes. The local demo server continues
to show a reset link on the page instead of sending email. Hosted newsletter
subscriptions are stored in `public.newsletter_subscribers` and use the same
Resend environment variables to send a thank-you email on each signup
submission. To send to all subscriber addresses, verify a domain in Resend and
use a sender address on that domain; `onboarding@resend.dev` is test-only.
