# S.S. Technologies customer portal

The customer-facing React/Vite portal and the employee API run from this project. Products, services, customer details, orders, enquiries, tickets, ticket history, and login sessions are stored in separate SQLite tables. Customer pages can submit quote requests, pre-sales enquiries, and technical support tickets; only authenticated employees can access management records.

## Requirements

- Node.js 22.13 or later
- Local employee email/password accounts

## Local development

1. Copy `.env.example` to `.env`.
2. Set a random `SESSION_SECRET` of at least 32 characters.
3. Run `npm install`.
4. Run `npm run dev` from the project root. It starts the API, waits for `/api/health`, then starts Vite.

The API listens on port 3001 and Vite on port 5173. The Vite server forwards `/api` requests to the API; strict port binding prevents silently switching to a port that the API has not been configured to trust. The SQLite database and private ticket attachments are created under `data/` by default. To run only the API, use `npm run server`.

## Local employee accounts

The SQLite database is the source of truth for employee accounts and password hashes. On the first startup after this migration, the server imports available credentials from `.employee-accounts.json` only when an account has no stored credential. Existing salted hashes and accounts are preserved; the account file is not reapplied on later startups. `.employee-accounts.json` is excluded from Git and is plaintext on disk, so protect it and never commit or share it.

```json
[
  {
    "name": "Admin Name",
    "email": "admin@example.com",
    "password": "replace-with-a-private-password",
    "role": "Admin"
  },
  {
    "name": "Employee Name",
    "email": "employee@example.com",
    "password": "replace-with-a-different-private-password",
    "role": "Employee"
  }
]
```

The initial account migration adds the requested 8 Admin and 4 Employee accounts. Existing credentials are retained where available. Accounts without an existing password are created inactive until an Admin issues a setup link; no passwords are generated or assumed.

## Employee Management

Sign in as an Admin and select **User Management**. Admins can view all accounts, add Admins or Employees, edit names and email addresses, change roles, activate or deactivate accounts, and issue password setup/reset links. New accounts are stored in SQLite immediately and appear after existing rows in the table. Passwords are set through a random, one-use link that expires in 24 hours; the link is shown to the Admin and must be shared securely with the employee. The app does not send email automatically. New passwords must be at least 12 characters.

Employees can view their own name, email, and role in the Employee Portal. The backend enforces Admin-only account management; deactivated accounts cannot sign in or keep using an existing session. The database uses `employees` for account identity, status, role and creator; `employee_credentials` stores salted scrypt password hashes; `employee_password_setup_tokens` stores one-use token hashes and expiry; and `schema_migrations` tracks idempotent imports. The default database file is `data/portal.sqlite`.

## Branding and theme

- Replace `src/assets/company-logo.png` to update the company logo. `src/App.jsx` imports that asset once and uses it in the header, employee sign-in panel, and footer.
- Change the colors and font in the `:root` block at the top of `src/index.css`. It contains `--color-primary`, `--color-secondary`, `--color-background`, `--color-sidebar`, `--color-header`, `--color-button`, `--color-button-hover`, `--color-text`, `--color-card-background`, `--color-border`, and `--font-family`. The current dashboard uses horizontal tabs rather than a sidebar; `--color-sidebar` is available for that surface if one is added.

## Server configuration

| Variable | Purpose |
| --- | --- |
| `SESSION_SECRET` | Random server-side session signing secret (minimum 32 characters) |
| `APP_ORIGIN` | Browser origin allowed to make authenticated changes; local development accepts `localhost` and `127.0.0.1` aliases |
| `PORTAL_DB_PATH` | Optional SQLite database path |
| `PORTAL_ATTACHMENT_PATH` | Optional private attachment storage path |
| `PORT` / `HOST` | Optional API listen address; development defaults to `127.0.0.1`, production to `0.0.0.0` |

Sessions are stored in SQLite and use HTTP-only, SameSite cookies; production cookies are Secure. Local account passwords are stored as per-account salted scrypt hashes.

## Product inventory

Admins can set each product's **Quantity on hand** from the Products dashboard. Existing products are initialized with a quantity of zero, so set the actual counts before customers can request them. Customers only see available products with stock, and the API checks requested quantities against current stock.

Customer submissions are quote requests and do not reserve stock. Stock is deducted atomically when an employee moves an order to **PROCESSING**. Moving a processing order back to **NEW** or **CANCELLED** restores its stock. Products linked to order history cannot be permanently deleted; mark them Discontinued instead.

## Production

Set `NODE_ENV=production`, configure a strong `SESSION_SECRET`, set `APP_ORIGIN` to the HTTPS deployment origin, and ensure the persistent SQLite database has at least one active Admin. For a new database, provide a private `.employee-accounts.json` bootstrap file with an existing Admin credential before the first production startup. Build and start with:

```text
npm run build
npm start
```

The Node server serves the built site and API. Keep the `data/` directory on persistent storage, restrict access to it, and back up the SQLite database and attachment directory together. Do not commit `.env`, the database, or uploaded attachments.

## Existing browser records

Previous versions stored orders, quotations, and tickets in browser `localStorage`; the new app does not expose or use those records as a public lookup. To move records from an existing browser into SQLite, sign in as an Admin in that same browser and use **Import saved browser records** in the dashboard. Imports are deduplicated by record ID. Repeat for each browser that contains legacy records. Employee management APIs and ticket attachments require an authenticated local employee account.

Products and services are initialized in SQLite from the portal's starter catalog only when their respective tables are empty. Existing catalog entries are not overwritten or re-added if removed. Admins can maintain them from the dashboard; customer-facing lists are loaded from the database.
