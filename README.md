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

Copy `.employee-accounts.example.json` to `.employee-accounts.json` in the project root and add employee accounts to the private file. `.employee-accounts.json` is excluded from Git; never remove that ignore rule or commit the file. Each employee needs a unique email. Development passwords must be at least 6 characters; production passwords must be at least 12 characters. Every configured password must meet the production minimum before starting with `NODE_ENV=production`. Supported roles are `Admin` and `Employee`.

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

Each account needs a name, email, password, and a role of `Admin` or `Employee`. The server hashes passwords with scrypt and stores salted hashes in SQLite; plaintext passwords are only read by the server at startup and are never sent to the browser. This ignored local file is not encrypted, so protect access to the computer and do not commit or share the file. Add an initial Admin by adding an object with `"role": "Admin"`; reset a password by editing that account's `"password"` value. Restart the API after any account change. There is no public sign-up or password-reset endpoint.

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

Set `NODE_ENV=production`, configure a strong `SESSION_SECRET`, set `APP_ORIGIN` to the HTTPS deployment origin, and provide `.employee-accounts.json` with at least one local Admin account on the server. Build and start with:

```text
npm run build
npm start
```

The Node server serves the built site and API. Keep the `data/` directory on persistent storage, restrict access to it, and back up the SQLite database and attachment directory together. Do not commit `.env`, the database, or uploaded attachments.

## Existing browser records

Previous versions stored orders, quotations, and tickets in browser `localStorage`; the new app does not expose or use those records as a public lookup. To move records from an existing browser into SQLite, sign in as an Admin in that same browser and use **Import saved browser records** in the dashboard. Imports are deduplicated by record ID. Repeat for each browser that contains legacy records. Employee management APIs and ticket attachments require an authenticated local employee account.

Products and services are initialized in SQLite from the portal's starter catalog on first database creation. Afterward, Admins can maintain them from the dashboard; customer-facing lists are loaded from the database.
