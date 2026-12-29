# S.S. Technologies — Customer & Operations Portal
**Project Documentation & Cloud Hosting Plan Guide**  
**Live URL:** https://s-stechnologies.vercel.app  
**Repository:** `https://github.com/nxt-swayam/SSTech`  
**Prepared:** December 2026

> [!NOTE]
> This document is client-safe. It contains **no passwords, API keys, or secret tokens**.

---

## 1. System Architecture

The portal is a full-stack web application deployed on **Vercel**, backed by **Turso** (cloud SQLite database), **Vercel Blob** (private file storage), **Resend** (email notifications), and **Vercel Analytics** (live visitor tracking).

```mermaid
flowchart LR
  Customer["Customers & Staff\n(Desktop / Mobile)"] --> Vercel["Vercel\n(React/Vite UI + /api Serverless)"]
  Vercel --> Turso[("Turso Cloud SQLite\n(aws-ap-south-1 Mumbai)")]
  Vercel --> Blob["Vercel Blob\n(Private Ticket Attachments)"]
  Vercel --> Resend["Resend HTTPS API\n(Email Alerts to Gmail/Work Mail)"]
  Vercel --> Analytics["Vercel Web Analytics\n(Pageviews & Traffic)"]
```

---

## 2. All Implemented Features

### Customer-Facing Portal
- **Order Desk / Quote Requests** — Browse active services and in-stock products, adjust quantities (validated against live stock), view real-time GST/discount/total calculation, and submit quote requests.
- **Order Confirmation & Download** — Displays order reference number, printable summary, and downloadable HTML order confirmation.
- **Technical Support Tickets** — Submit categorized tickets with priority (`Low`, `Medium`, `High`, `Critical`), detailed description, and **optional file attachment** (JPG, PNG, WebP, PDF, DOC, DOCX — up to **4 MB** on live Vercel).
- **Pre-Sales Enquiries** — Submit general product/service/pricing enquiries before placing an order.
- **Responsive Design & Branding** — Optimized for desktop, tablet, and mobile with the official S.S. Technologies logo and centralized CSS theme variables.

### Employee & Admin Operations Dashboard
- **Secure Role-Based Authentication** — Email/password login with salted `scrypt` password hashes stored in Turso and HTTP-only, `SameSite=Lax`, `Secure` session cookies stored server-side.
- **Operations Overview** — Live KPI counters for Total Orders, Pending Orders, Open Tickets, Resolved Tickets, and New Enquiries.
- **Queue Management & Search** — Switch between Support Tickets, Enquiries, Orders, Products, Services, and Customers with live search across records.
- **Ticket & Order Assignment Dropdown** — Admins assign active employees from a verified dropdown (eliminating email typos).
- **Inventory & Atomic Stock Control** — Stock is checked on order creation, atomically deducted when an order moves to `PROCESSING`, and restored if moved back to `NEW` or `CANCELLED`.
- **Ticket History & Private Attachments** — Every ticket update logs into `ticket_history`; uploaded customer files are stored privately in **Vercel Blob** and downloaded only through authenticated employee endpoints.
- **Admin User Management Tab** — Create new employees/admins, edit names/emails/roles, activate/deactivate accounts, safeguard against removing the last active Admin, and generate single-use **24-hour password setup / reset links** (`/?setup=<token>`).
- **Automated Email Notifications (Resend)** —
  - **All 8 Admins** receive an email notification whenever a **new Order or Support Ticket** is submitted.
  - **Assigned Employee** receives an email with full details and a portal link whenever an **Order or Ticket is assigned or reassigned**.
  - Email delivery is non-blocking so database saves always succeed even if an email provider is temporarily unavailable.
- **Legacy Browser Data Import** — Admin tool to import old `localStorage` records into Turso (deduplicated by ID).
- **Vercel Web Analytics** — Cookie-less, privacy-friendly visitor and pageview tracking.

---

## 3. Technical Requirements

| Component | Requirement / Stack |
| :--- | :--- |
| **Runtime** | Node.js `>= 22.13.0` |
| **Frontend** | React 19, Vite 8, CSS Custom Properties, `@vercel/analytics` |
| **Backend API** | Express 5, `express-session`, `multer` (packaged as Vercel Serverless Function via `api/index.js`) |
| **Database** | Turso Cloud SQLite (`@libsql/client`) — 11 tables, WAL/foreign keys, automatic schema migrations |
| **File Storage** | Vercel Blob (`@vercel/blob`, **Private** store) |
| **Email Service** | Resend HTTPS REST API (zero extra dependency) |
| **Browser Support** | Modern Chrome, Edge, Firefox, Safari (desktop & mobile) |

### Required Environment Variables (Configured in Vercel)
- `NODE_ENV` (`production`)
- `SESSION_SECRET` (random 32+ char string)
- `APP_ORIGIN` / `APP_PUBLIC_URL` (`https://s-stechnologies.vercel.app`)
- `TURSO_DATABASE_URL` & `TURSO_AUTH_TOKEN`
- `BLOB_READ_WRITE_TOKEN` (auto-added by connecting Vercel Blob store)
- `RESEND_API_KEY`, `MAIL_FROM`, `ADMIN_NOTIFICATION_EMAIL`

---

## 4. Database Tables & Current Team Directory

### SQLite / Turso Tables (11 Tables)
`customers`, `employees`, `employee_credentials`, `employee_password_setup_tokens`, `schema_migrations`, `products`, `services`, `orders`, `order_items`, `enquiries`, `tickets`, `ticket_history`, `sessions`.

### Configured Accounts (12 Active Users)

| Name | Email | Role |
| :--- | :--- | :--- |
| Nilesh | `nileshs@s-stechnologies.com` | Admin |
| Accounts | `accounts@s-stechnologies.com` | Admin |
| Sachin | `sachin@s-stechnologies.com` | Admin |
| Prachi | `prachi.nigavale@s-stechnologies.com` | Admin |
| Vinod | `vinodg@s-stechnologies.com` | Admin |
| Support | `support@s-stechnologies.com` | Admin |
| Rashmi | `rashmi@s-stechnologies.com` | Admin |
| Rutuja | `rutuja.utekar@s-stechnologies.com` | Admin |
| Vikas | `vikasy@s-stechnologies.com` | Employee |
| Daksh | `dakshn@s-stechnologies.com` | Employee |
| Gopal | `bgopal33@gmail.com` | Employee |
| Akshay | `abaragude@gmail.com` | Employee |

> [!TIP]
> All 8 Admin emails are configured for **`ADMIN_NOTIFICATION_EMAIL`** so every new order and support ticket alerts the admin team.

---

## 5. Turso Cloud Database Plans & Pricing

*Pricing shown reflects the **Yearly billing** view from the Turso Billing dashboard (plus Enterprise custom option).*

| Feature | Free *(Current Plan)* | Developer | Scaler *(Most Popular)* | Pro | Enterprise |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Price (Yearly Billing)** | **\$0 / month** | **\$4.99 / month** *(\$59.88/yr)* | **\$24.92 / month** | **\$416.58 / month** | Custom pricing |
| **Best For** | Starting out / small-to-medium portals | Solo developers & growing production apps | Small teams shipping apps that scale | Demanding high-scale production apps | BYOC, Dedicated Cloud & on-prem |
| **Databases** | 100 | Unlimited | Unlimited | Unlimited | Custom |
| **Storage** | **5 GB** | **9 GB** *(+\$0.75 / GB)* | **24 GB** *(+\$0.50 / GB)* | **50 GB** *(+\$0.45 / GB)* | Custom |
| **Monthly Rows Read** | **500 Million** | **2.5 Billion** *(+\$1 / Billion)* | **100 Billion** *(+\$0.80 / Billion)* | **250 Billion** *(+\$0.75 / Billion)* | Custom |
| **Monthly Rows Written** | **10 Million** | **25 Million** *(+\$1 / Million)* | **100 Million** *(+\$0.80 / Million)* | **250 Million** *(+\$0.75 / Million)* | Custom |
| **Monthly Syncs** | **3 GB** | **10 GB** *(+\$0.35 / GB)* | **24 GB** *(+\$0.25 / GB)* | **100 GB** *(+\$0.15 / GB)* | Custom |
| **Audit Logs** | — | 3 Day Retention | 14 Day Retention | 30 Day Retention | Custom |
| **Point-In-Time Restore** | 1 day | 10 days | 30 days | 90 days | Custom |
| **Restore Deleted DBs** | — | ✓ | ✓ | ✓ | ✓ |
| **DPA** | — | ✓ | ✓ | ✓ | ✓ |
| **IP Allow Lists** | — | ✓ | ✓ | ✓ | ✓ |
| **AWS VPC Allow Lists** | — | ✓ | ✓ | ✓ | ✓ |
| **Teams** | — | — | ✓ | ✓ | ✓ |
| **SSO** | — | — | — | ✓ | ✓ |
| **BYOK Encryption** | — | — | — | ✓ | ✓ |
| **HIPAA / SOC2** | — | — | — | ✓ | ✓ |
| **BYOC Deployment** | — | — | — | — | ✓ |
| **Support** | Community | Community | Community | Priority Email & Slack | Dedicated |

### Current Live Turso Usage Snapshot
| Metric | Used | Free Plan Limit | % Used |
| :--- | :--- | :--- | :--- |
| **Monthly Rows Read** | 1.54K | 500M | < 0.01% |
| **Monthly Rows Written** | 242 | 10M | < 0.01% |
| **Monthly Syncs** | 0 B | 3 GB | 0% |
| **Storage** | 167.94 KB | 5 GB | < 0.01% |
| **Total Databases** | 1 | 100 | 1% |

---

## 6. Vercel Hosting & Blob Storage Plans

### Vercel Platform Plans

| Feature | Hobby *(Current)* | Pro | Enterprise |
| :--- | :--- | :--- | :--- |
| **Price** | **\$0 / month** | **\$20 / month per seat** | Custom pricing |
| **Intended Use** | Personal / non-commercial / testing | **Commercial & production business sites** | Large organizations |
| **Included Usage Credit** | Hard free caps (pauses if exceeded) | \$20 usage credit per seat/month | Custom contract |
| **Fast Data Transfer (CDN)** | 100 GB / month | Flat-rate tier (~1 TB included; ~\$0.15/GB overage) | Custom |
| **Fast Origin Transfer** | 10 GB / month | Metered on-demand (~\$0.06/GB) | Custom |
| **Web Analytics** | Included | Included | Included |
| **Support & SLA** | Community | Standard | Dedicated + SLA, SAML/SSO, HIPAA BAA |

> [!IMPORTANT]
> Vercel's **Hobby (\$0)** plan is officially for **non-commercial/personal** use. For live business operations, upgrading to **Vercel Pro (\$20/month)** is recommended once client launch is finalized.

### Vercel Blob Storage (Ticket File Attachments)

| Resource / Operation | Hobby Free Allowance | Pro / Enterprise On-Demand Rate |
| :--- | :--- | :--- |
| **Storage Size** | **1 GB / month** | \$0.023 per GB / month |
| **Simple Operations** (`GET`, `HEAD`) | **10,000 / month** | \$0.40 per 1M operations |
| **Advanced Operations** (`PUT`, `POST`) | **2,000 / month** | \$5.00 per 1M operations |
| **Blob Data Transfer** | **10 GB / month** | \$0.05 per GB |

---

## 7. Email Notification Service (Resend)

| Plan | Price | Allowance | Notes |
| :--- | :--- | :--- | :--- |
| **Free** *(Current)* | **\$0 / month** | **3,000 emails / month** (100/day) | Uses HTTPS API; delivers straight to Gmail & business email |
| **Paid (Pro)** | Starts around **\$20 / month** | Higher monthly volume | Upgrade only if email volume exceeds 3,000/month |

> [!WARNING]
> **Action Item for Production Emails:** Resend's default sender (`onboarding@resend.dev`) only delivers to the account owner's verified email address. To deliver to all 8 `@s-stechnologies.com` admins and Gmail employees, **verify `s-stechnologies.com` in Resend → Domains** (free DNS records) and update `MAIL_FROM` to `S.S. Technologies <noreply@s-stechnologies.com>`.

---

## 8. Easy Customization Locations

- **Company Logo:** Replace `src/assets/company-logo.png` (imported once in `src/App.jsx`).
- **Theme Colors & Font:** Edit the `:root` block in `src/index.css` (lines 1–12: `--color-primary`, `--color-secondary`, `--color-background`, `--color-sidebar`, `--color-header`, `--color-button`, `--color-button-hover`, `--color-text`, `--color-card-background`, `--color-border`, `--font-family`).

---

## 9. Recommended Launch Checklist for Client

1. **Verify `s-stechnologies.com` in Resend** and update `MAIL_FROM` so all 12 staff members receive emails.
2. **Replace the shared initial password** with unique strong passwords (12+ characters) via the **User Management** tab.
3. **Rotate `TURSO_AUTH_TOKEN` and `RESEND_API_KEY`** after handover and update them in Vercel Environment Variables.
4. **Add actual stock counts** (`Quantity on hand`) for each product in the Products dashboard so customers can request quotes.
5. **Plan Upgrade Path:** Current usage fits comfortably inside **Free tiers (\$0/month)**. For official commercial SLA, point-in-time DB backups (10–30 days), and team seats:
   - **Recommended Production Combo:** Vercel Pro (**\$20/mo**) + Turso Developer (**\$4.99/mo yearly**) + Resend Free (**\$0/mo**) ≈ **\$24.99/month**.
