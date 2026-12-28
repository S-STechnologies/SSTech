<<<<<<< HEAD
# S.S. Technologies customer portal

The customer-facing React/Vite portal and the employee API run from this project. Products, services, customer details, orders, enquiries, tickets, ticket history, and login sessions are stored in separate SQLite tables. Customer pages can submit quote requests, pre-sales enquiries, and technical support tickets; only authenticated employees can access management records.

## Requirements

- Node.js 22.13 or later
- Local employee email/password accounts

## Local development

1. Copy `.env.example` to `.env`.
2. Set a random `SESSION_SECRET` of at least 32 characters and configure `LOCAL_EMPLOYEE_ACCOUNTS_JSON` with at least one Admin account.
3. Run `npm install`.
4. In one terminal, run `npm run server`; in another, run `npm run dev`.

The API listens on port 3001 and Vite on port 5173. The Vite server forwards `/api` requests to the API. The SQLite database and private ticket attachments are created under `data/` by default.

## Local employee accounts

Add accounts to `LOCAL_EMPLOYEE_ACCOUNTS_JSON` in `.env` as a JSON array. Each employee needs a unique email. Development passwords must be at least 6 characters; production passwords must be at least 12 characters. Supported roles are `Admin` and `Employee`.

```dotenv
LOCAL_EMPLOYEE_ACCOUNTS_JSON='[{"name":"Admin Name","email":"admin@example.com","password":"replace-with-a-private-password","role":"Admin"},{"name":"Employee Name","email":"employee@example.com","password":"replace-with-a-different-private-password","role":"Employee"}]'
```

Each account needs a name, email, password, and a role of `Admin` or `Employee`. The server hashes passwords with scrypt and stores salted hashes in SQLite; passwords are not sent to the browser or stored in source code. Add, update, or remove accounts in `.env`, then restart the server. Keep `.env` private and do not commit it.

## Server configuration

| Variable | Purpose |
| --- | --- |
| `LOCAL_EMPLOYEE_ACCOUNTS_JSON` | Server-only JSON array of employee names, emails, passwords, and roles |
| `SESSION_SECRET` | Random server-side session signing secret (minimum 32 characters) |
| `APP_ORIGIN` | Browser origin allowed to make authenticated changes; local development accepts `localhost` and `127.0.0.1` aliases |
| `PORTAL_DB_PATH` | Optional SQLite database path |
| `PORTAL_ATTACHMENT_PATH` | Optional private attachment storage path |
| `PORT` / `HOST` | Optional API listen address |

Sessions are stored in SQLite and use HTTP-only, SameSite cookies; production cookies are Secure. Local account passwords are stored as per-account salted scrypt hashes.

## Product inventory

Admins can set each product's **Quantity on hand** from the Products dashboard. Existing products are initialized with a quantity of zero, so set the actual counts before customers can request them. Customers only see available products with stock, and the API checks requested quantities against current stock.

Customer submissions are quote requests and do not reserve stock. Stock is deducted atomically when an employee moves an order to **PROCESSING**. Moving a processing order back to **NEW** or **CANCELLED** restores its stock. Products linked to order history cannot be permanently deleted; mark them Discontinued instead.

## Production

Set `NODE_ENV=production`, configure a strong `SESSION_SECRET`, set `APP_ORIGIN` to the HTTPS deployment origin, and configure at least one local Admin account. Build and start with:

```text
npm run build
npm start
```

The Node server serves the built site and API. Keep the `data/` directory on persistent storage, restrict access to it, and back up the SQLite database and attachment directory together. Do not commit `.env`, the database, or uploaded attachments.

## Existing browser records

Previous versions stored orders, quotations, and tickets in browser `localStorage`; the new app does not expose or use those records as a public lookup. To move records from an existing browser into SQLite, sign in as an Admin in that same browser and use **Import saved browser records** in the dashboard. Imports are deduplicated by record ID. Repeat for each browser that contains legacy records. Employee management APIs and ticket attachments require an authenticated local employee account.

Products and services are initialized in SQLite from the portal's starter catalog on first database creation. Afterward, Admins can maintain them from the dashboard; customer-facing lists are loaded from the database.
=======
# SSTech
>>>>>>> d42846c6376463a4c92f5e16391345742f801cda
